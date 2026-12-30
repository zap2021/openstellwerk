import type { FastifyInstance } from "fastify";
import {
  blockOccupied, EMPTY_LAYOUT, feedbackBuses, isSafeRoute, routeCommands, stateCount, tileCommands, turnoutAddresses, validateLayout,
  type Layout, type LayoutCommand, type Route, type RouteStep,
} from "@openstellwerk/protocol";
import { buildRoute, findWays, guardedBlocks, routeName, unwatchedBlocks, wayKey, withoutAddress } from "@openstellwerk/protocol/route-finder";
import { Interlocking, type EndedRoute, type RouteState } from "@openstellwerk/interlocking";
import { JsonFile } from "./json-file.js";
import type { RouteRun, Station } from "./station.js";

/** `session`: die Verbindung, für die der Auftrag gegeben wurde; an eine andere Zentrale geht er nicht. */
interface Job { session: unknown; total: number; sent: number; resolve: () => void; reject: (e: Error) => void; onStep?: (done: number) => void }

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const commandKey = (c: LayoutCommand) => `${c.type}:${c.address}`;

/** Jede Adresse, die ein Feld in irgendeiner Stellung schaltet, auch die zweite von Dreiwegweichen und Doppelkreuzungen. */
const allCommands = (tiles: Layout["tiles"]) => tiles.flatMap((t) => Array.from({ length: stateCount(t) }, (_, state) => tileCommands(t, state)).flat());
const usedAddresses = (layout: Layout) => new Set(allCommands(layout.tiles).map(commandKey));

/**
 * Signal box: keeps the track diagram and turns clicks and routes into commands for the station.
 * All switching goes through one queue, so two solenoids never draw current at the same time.
 */
/** So lange nach einem Schaltbefehl gilt eine gemeldete Weichenlage als womöglich veraltet. */
const RECENT_MS = 1000;

/** „Von – Nach“: ein Weg, der im Betrieb gesucht und sofort gestellt wurde. Er steht nicht im Gleisbild und wird nicht gespeichert. */
export interface LiveRoute {
  id: string; name: string; from: string; to: string;
  /** über die Sicherung gestellt; sonst wurden nur die Weichen geschaltet */
  secured: boolean;
  steps: RouteStep[];
  /** befahrene Gleise für die Anzeige: Feld und Index in tilePaths */
  passes: [tileId: string, path: number][];
}

export const DEMO_REFUSES = "In der Demo wird nichts gespeichert, damit deine eigenen Daten bleiben, wie sie sind. Beende zuerst die Demo.";

export class SignalBox {
  private layout: Layout;
  private file: JsonFile<Layout>;
  private pending: { c: LayoutCommand; job: Job }[] = [];
  private draining = false;
  /** Lampen warten getrennt, je Adresse nur der neueste Befehl. Sie gehören zu keinem Job und fahren nur, wenn `pending` leer ist. */
  private lamps = new Map<string, LayoutCommand>();
  private used: Set<string>;
  /** Das gespeicherte Gleisbild war nicht lesbar: Welche Adressen Weichen und Signalen gehören, ist unbekannt, bis eins gespeichert wird. */
  private unknown = false;
  private savedListeners: (() => void)[] = [];
  private routeRun?: RouteRun;
  private il: Interlocking;
  private ticker?: NodeJS.Timeout;
  /** End events of an interlocking that was replaced by save(); handed out by the next drainEnded(). */
  private endedBuffer: EndedRoute[] = [];
  private endedListeners: ((e: EndedRoute) => void)[] = [];

  constructor(private station: Station, file?: string, private gapMs = 250, private releaseHoldMs = 1500) {
    this.file = new JsonFile(file);
    this.layout = structuredClone(EMPTY_LAYOUT);
    const stored = this.file.read();
    if (stored) {
      try { this.layout = validateLayout(stored); } catch (e) { console.error("layout.json ignoriert:", (e as Error).message); this.file.markDamaged(); }
    } else if (stored !== undefined) this.file.markDamaged();
    this.unknown = this.file.damaged;
    this.used = usedAddresses(this.layout);
    this.il = new Interlocking(this.layout, { releaseHold: this.releaseHoldMs });
    station.addExtra(() => ({ layout: this.layout, routeRun: this.routeRun, interlocking: this.il.states(), ...(this.live.size ? { liveRoutes: [...this.live.values()].map((l) => l.shown) } : {}) }));
    station.on("connected", () => {
      for (const [id, l] of this.live) if (!l.shown.secured) this.live.delete(id); // was die Weichen inzwischen taten, ist unbekannt
      this.sync();
      // every connect, not only the first: it may be another station (demo, then real) or the last Halt may not have arrived
      this.haltRouteSignals();
    });
    station.on("resync", () => this.sync()); // the station was restarted: its reports of the meantime are missing
    station.on("state", () => this.evaluate());
    station.on("state", (s) => { if (!s.connected) this.lamps.clear(); }); // nach dem Verbinden kommt der ganze Stand neu
    this.pin();
  }

  get(): Layout { return this.layout; }

  /** „Von – Nach“-Wege, die gerade gestellt sind */
  private live = new Map<string, { shown: LiveRoute; route: Route }>();
  private liveCount = 0;

  /** Eine Fahrstraße des Gleisbilds oder ein gerade gestellter „Von – Nach“-Weg */
  route(id: string): Route | undefined { return this.layout.routes.find((r) => r.id === id) ?? this.live.get(id)?.route; }

  /** „turnout:5“, „ext:7“: alle Adressen, die das Gleisbild schaltet. */
  addresses(): ReadonlySet<string> { return this.used; }

  /** Ohne lesbares Gleisbild schützt nichts die Weichen und Signale vor einer Lampe mit derselben Adresse. */
  get addressesUnknown(): boolean { return this.unknown; }

  /** Nach jedem neuen Gleisbild, egal ob gespeichert, wiederhergestellt oder aus der Demo. */
  onSaved(listener: () => void) { this.savedListeners.push(listener); }

  /** Weiterer Grund, das Gleisbild gerade nicht zu ersetzen (Zielfahrt zwischen zwei Abschnitten, Messreihe); main.ts setzt das. */
  inUse: () => string | undefined = () => undefined;
  /** Warum das Gleisbild gerade nicht ersetzt werden darf, oder undefined. */
  busyReason(): string | undefined { return this.il.states().length ? "Es sind noch Fahrstraßen angefordert; zuerst auflösen" : this.inUse(); }

  private lent = false;

  /**
   * Für die Demo: `example` gilt statt des eigenen Gleisbilds, bis die Rückgabe aufgerufen wird (ohne Angabe bleibt das eigene).
   * Auf die Platte kommt nichts, und bis dahin lässt sich auch nichts ändern: Es ginge am Ende verloren.
   */
  lend(example?: unknown): () => void {
    const busy = this.busyReason();
    if (busy) throw httpError(409, busy);
    const shown = example === undefined ? this.layout : validateLayout(example);
    const resume = this.file.pause(), own = this.layout, { unknown } = this;
    this.lent = true;
    this.replace(shown);
    return () => { this.replace(own); this.unknown = unknown; this.lent = false; resume(); };
  }

  /** Replace the diagram (validated); returns the normalised version. */
  save(input: unknown): Layout {
    if (this.lent) throw httpError(409, DEMO_REFUSES);
    const busy = this.busyReason();
    if (busy) throw httpError(409, busy);
    let next: Layout;
    try { next = validateLayout(input); } catch (e) { throw httpError(400, (e as Error).message); }
    return this.replace(next);
  }

  private replace(next: Layout): Layout {
    this.layout = next;
    this.collectEnded(); // a route that just completed must not get lost with the old interlocking
    this.il = new Interlocking(this.layout, { releaseHold: this.releaseHoldMs });
    this.live.clear();
    this.used = usedAddresses(this.layout);
    this.unknown = false;
    for (const key of this.used) this.lamps.delete(key);
    this.file.write(() => this.layout);
    this.pin();
    this.sync();
    for (const l of this.savedListeners) { try { l(); } catch (e) { console.error("Gleisbild: Zuhörer fehlgeschlagen:", (e as Error).message); } }
    this.station.notify();
    return this.layout;
  }

  /** Detectors used in the diagram must report even when their monitor tab is closed. */
  private pin() {
    const buses = feedbackBuses(this.layout);
    this.station.pinMonitors({ rmbus: buses.has("rbus"), detectors: buses.has("loconet") || buses.has("can"), clock: this.layout.tiles.length > 0 }); // the clock feeds the second screen
  }

  /** Fetch what the diagram shows: turnout positions, signal aspects, detector states. */
  sync() {
    if (!this.station.client.connected) return;
    this.station.refreshTurnouts(turnoutAddresses(this.layout));
    for (const t of this.layout.tiles) {
      if (t.kind === "signal" && t.signalMode === "ext" && t.address !== undefined) void this.station.getExtAccessory(t.address).catch(() => undefined);
    }
    const buses = feedbackBuses(this.layout);
    try {
      if (buses.has("rbus")) this.station.pollRmBus();
      if (buses.has("can")) this.station.pollCanDetectors();
    } catch { /* disconnected meanwhile */ }
  }

  /** Letzter Schaltbefehl je Adresse: kurz danach ist die gemeldete Lage womöglich noch die alte. */
  private lastSent = new Map<string, number>();

  private send(c: LayoutCommand) {
    this.lastSent.set(commandKey(c), Date.now());
    if (c.type === "turnout") this.station.setTurnout(c.address, c.output);
    else this.station.setExtAccessory(c.address, c.value);
  }

  /**
   * Run commands one after the other with a pause in between; resolves when the last one is out.
   * `urgent` commands (the interlocking's signal Halt, releases) go to the front: they must not wait behind
   * a long, unrelated switching job. Still one command at a time, so two solenoids never draw current together.
   */
  private enqueue(commands: LayoutCommand[], onStep?: (done: number) => void, urgent = false): Promise<void> {
    if (!commands.length) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const job: Job = { session: this.station.client.session, total: commands.length, sent: 0, resolve, reject, onStep };
      const items = commands.map((c) => ({ c, job }));
      if (urgent) { this.supersede(commands); this.pending.unshift(...items); } else this.pending.push(...items);
      void this.drain();
    });
  }

  /**
   * An urgent command (Halt, release) replaces everything still queued for the same address. Otherwise the older
   * Fahrt of a route that was released meanwhile would go out after the Halt, with the locking already gone.
   * The dropped commands count as done for their jobs, so nobody waits for them.
   */
  private supersede(urgent: LayoutCommand[]): LayoutCommand[] {
    const keys = new Set(urgent.map(commandKey));
    const dropped = this.pending.filter((i) => keys.has(commandKey(i.c)));
    if (!dropped.length) return [];
    this.pending = this.pending.filter((i) => !keys.has(commandKey(i.c)));
    for (const { job } of dropped) job.total--;
    for (const job of new Set(dropped.map((i) => i.job))) {
      // nothing left to send for this job; a job that is already complete was resolved by drain()
      if (job.sent >= job.total && !this.pending.some((i) => i.job === job)) job.resolve();
    }
    return dropped.map((i) => i.c);
  }

  private async drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.pending.length || this.lamps.size) {
        const next = this.pending.shift();
        if (!next) { await this.sendLamp(); continue; }
        const { c, job } = next;
        const { connected, session } = this.station.client;
        if (!connected || job.session !== session) {
          const lost = (j: Job) => !connected || j.session !== session;
          const jobs = new Set([job, ...this.pending.map((i) => i.job)].filter(lost));
          this.pending = this.pending.filter((i) => !lost(i.job));
          for (const j of jobs) j.reject(httpError(409, "Die Verbindung zur Zentrale ist inzwischen getrennt, der Befehl wurde nicht gesendet"));
          continue;
        }
        this.send(c);
        job.sent++; // not inside the optional call: `onStep?.(++sent)` skips its argument when there is no onStep
        job.onStep?.(job.sent);
        await new Promise((r) => setTimeout(r, this.gapMs));
        if (job.sent === job.total) job.resolve();
        // wer auf diesen Befehl gewartet hat, darf den nächsten geben, bevor eine Lampe drankommt
        if (!this.pending.length && this.lamps.size) await new Promise((r) => setImmediate(r));
      }
    } finally { this.draining = false; }
  }

  /** Eine Lampe an einem Schaltdecoder, nachrangig zu allem anderen. Adressen des Gleisbilds und Befehle ohne Verbindung verfallen. */
  queueLamp(c: LayoutCommand): void {
    if (!this.station.client.connected || this.unknown || this.used.has(commandKey(c))) return;
    this.lamps.set(commandKey(c), c);
    void this.drain();
  }

  /** Nimmt einen wartenden Lampenbefehl zurück. */
  dropLamp(key: string): void { this.lamps.delete(key); }

  /** Eine wartende Lampe und die übliche Pause; ein Fehler hier darf die Warteschlange nicht anhalten. */
  private async sendLamp() {
    const [key, c] = this.lamps.entries().next().value!;
    this.lamps.delete(key);
    try { this.send(c); } catch (e) { console.error("Lampe nicht geschaltet:", (e as Error).message); }
    await new Promise((r) => setTimeout(r, this.gapMs));
  }

  async setTile(id: string, state: number) {
    const tile = this.layout.tiles.find((t) => t.id === id) ?? (() => { throw httpError(404, "Feld nicht gefunden"); })();
    const holder = this.il.lockedBy(id);
    if (holder) throw httpError(409, `Feld ist durch Fahrstraße „${this.route(holder)?.name ?? holder}“ verriegelt`);
    let commands: LayoutCommand[];
    try { commands = tileCommands(tile, state); } catch (e) { throw httpError(400, (e as Error).message); }
    if (commands.length === 0) throw httpError(409, "Dieses Feld ist noch mit keiner Adresse verknüpft");
    // The lock is on the hardware address: another tile may show the same turnout.
    for (const c of commands) this.assertAddressFree(c.type, c.address);
    if (!this.station.client.connected) throw httpError(409, "Keine Verbindung zur Zentrale");
    await this.enqueue(commands);
    return { ok: true, commands: commands.length };
  }

  /**
   * Refuse switching a turnout or DCCext address by hand while an interlocked route holds a tile that uses it.
   * Called by the direct switching endpoints, which do not go through setTile().
   */
  assertAddressFree(type: "turnout" | "ext", address: number) {
    const locked = this.il.lockedTiles();
    if (!locked.size) return;
    for (const t of this.layout.tiles) {
      if (!locked.has(t.id)) continue;
      const uses = Array.from({ length: stateCount(t) }, (_, i) => tileCommands(t, i)).flat().some((c) => c.type === type && c.address === address);
      if (uses) {
        const route = this.route(this.il.lockedBy(t.id)!);
        throw httpError(409, `Adresse ${address} ist durch Fahrstraße „${route?.name ?? "?"}“ verriegelt`);
      }
    }
  }

  /* ---------- interlocked routes ---------- */

  /** Request a route with safety checks; never throws. The turnouts are driven in the background, the signal clears last. */
  tryRequestRoute(id: string): { ok: true } | { ok: false; reason: string } {
    if (!this.station.client.connected) return { ok: false, reason: "Keine Verbindung zur Zentrale" };
    if (!this.station.powered) return { ok: false, reason: "Die Gleisspannung ist aus: Melder und Weichen sind dann nicht verlässlich" };
    try {
      const out = this.il.request(id, this.station.snapshot(), Date.now());
      if (!out.ok) return { ok: false, reason: out.reason ?? "Fahrstraße abgelehnt" };
      this.dispatch(this.settle(id, out.commands));
      this.startTicker();
      this.station.notify();
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
  }

  /**
   * Turnouts of a granted route that were just switched by hand or still have a command waiting: that command is dropped, the
   * wanted position is sent in any case, and the signal waits until reports of the old position have died down.
   * The same for its signals: a Fahrt given by hand must not go out while the turnouts still move. What was dropped may have
   * been a Halt, so the signal goes to Halt first.
   */
  private settle(id: string, commands: LayoutCommand[]): LayoutCommand[] {
    const all = this.il.switchCommands(id);
    const doubtful = new Set(this.supersede(all).map(commandKey));
    const signals = this.il.signalTiles(id);
    const halts = this.supersede(allCommands(signals)).length ? signals.flatMap((t) => tileCommands(t, 0)) : [];
    const now = Date.now();
    for (const c of all) if (now - (this.lastSent.get(commandKey(c)) ?? -Infinity) < RECENT_MS) doubtful.add(commandKey(c));
    if (!doubtful.size && !halts.length) return commands;
    const planned = new Set(commands.map(commandKey));
    const extra = all.filter((c) => doubtful.has(commandKey(c)) && !planned.has(commandKey(c)));
    this.il.distrustUntil(id, now + (halts.length + commands.length + extra.length) * this.gapMs + 1000);
    return [...halts, ...commands, ...extra];
  }

  /** Request a route for HTTP callers: refusal becomes a 409. */
  requestRoute(id: string) {
    if (!this.station.client.connected) throw httpError(409, "Keine Verbindung zur Zentrale");
    const out = this.tryRequestRoute(id);
    if (!out.ok) throw httpError(409, out.reason);
    return { ok: true };
  }

  /** Hear about every route that ends, right when it does (the timetable still drains the list below). */
  onEnded(listener: (e: EndedRoute) => void) { this.endedListeners.push(listener); }

  /** Move the interlocking's end events into the buffer and tell the listeners. Call after anything that can end a route. */
  private collectEnded() {
    const ended = this.il.drainEnded();
    if (!ended.length) return;
    this.endedBuffer.push(...ended);
    for (const e of ended) for (const l of this.endedListeners) { try { l(e); } catch (err) { console.error("Fahrstraßen-Ende:", (err as Error).message); } }
    for (const e of ended) if (this.live.delete(e.routeId)) this.il.forget(e.routeId); // erst jetzt: die Zuhörer fragen noch nach dem Namen
  }

  /** Routes that ended since the last call, with the reason. */
  drainEnded(): EndedRoute[] {
    this.collectEnded();
    const out = this.endedBuffer;
    this.endedBuffer = [];
    return out;
  }

  /**
   * After a connect: signals of routes between blocks go to Halt, whatever the last session left, except those an active route
   * has cleared. A Halt that was still waiting when the connection broke is caught up on this way, too.
   * Halt is the safe direction and idempotent; a failure is logged and must not escape the event handler.
   */
  private haltRouteSignals() {
    try { this.dispatch(this.routeSignalHalts(), true); } catch (e) { console.error("Signale auf Halt fehlgeschlagen:", (e as Error).message); }
  }

  private routeSignalHalts(): LayoutCommand[] {
    const ids = new Set<string>();
    for (const r of this.layout.routes) {
      if (!r.from && !r.to) continue;
      if (r.signal) ids.add(r.signal);
      for (const st of [...r.steps, ...(r.flank ?? [])]) ids.add(st.tileId);
    }
    const halts = (keep: (id: string) => boolean) => this.layout.tiles.filter((t) => t.kind === "signal" && keep(t.id)).flatMap((t) => tileCommands(t, 0));
    const cleared = this.il.clearedSignals(), held = new Set(halts((id) => cleared.has(id)).map(commandKey)); // two tiles may show the same signal
    return halts((id) => ids.has(id)).filter((c) => !held.has(commandKey(c)));
  }

  /** Cancel a route; with force (Notauflösung) also while a train is inside. */
  releaseRoute(id: string, force = false) {
    const out = this.il.release(id, force);
    if (!out.ok) throw httpError(409, out.reason ?? "Auflösen nicht möglich");
    this.dispatch(out.commands, true); // Halt for the signal
    this.collectEnded();
    if (!this.il.states().length) this.stopTicker();
    this.station.notify();
    return { ok: true };
  }

  routeStates(): RouteState[] { return this.il.states(); }

  /** Blocks of a requested route (empty when it is not requested). */
  routeBlocks(routeId: string): string[] { return this.il.routeBlocks(routeId); }

  /** Called on every station update. Frozen while disconnected: stale detector data must not release anything. */
  private evaluate() {
    if (!this.il.states().length) { this.stopTicker(); return; }
    if (!this.station.client.connected) return;
    // Ohne Gleisspannung melden manche Melder „frei“ und Weichen bewegen sich nicht: nichts entscheiden, danach neu beobachten.
    if (!this.station.powered) { this.il.restartHold(); return; }
    const commands = this.il.step(this.station.snapshot(), Date.now());
    this.dispatch(commands, true); // signals to Halt (or Fahrt after the positions are confirmed) do not wait in line
    this.collectEnded();
    if (!this.il.states().length) this.stopTicker();
  }

  private dispatch(commands: LayoutCommand[], urgent = false) {
    if (!commands.length) return;
    this.enqueue(commands, undefined, urgent).catch((e: Error) => console.error("Fahrstraßen-Befehl fehlgeschlagen:", e.message));
  }

  /** Timeouts need a clock even when nothing changes. */
  private startTicker() {
    this.ticker ??= setInterval(() => { this.evaluate(); this.station.notify(); }, 1000);
    this.ticker.unref();
  }
  private stopTicker() { clearInterval(this.ticker); this.ticker = undefined; }

  /**
   * „Von – Nach“: sucht den Weg und stellt ihn sofort. Haben alle Blöcke Melder, geht er durch die Sicherung wie jede gesicherte
   * Fahrstraße. Sonst werden nur die Weichen gestellt; was sich trotzdem prüfen lässt (gemeldete Belegung, Verriegelungen), wird geprüft.
   * `key` wählt einen bestimmten Weg (wayKey); den Weg selbst berechnet immer der Server.
   */
  requestLive(from: string, to: string, key?: string): { ok: true; id: string; secured: boolean; byHand: string[] } {
    const block = (id: string) => this.layout.blocks?.find((b) => b.id === id) ?? (() => { throw httpError(404, "Block nicht gefunden"); })();
    const names = [block(from).name, block(to).name];
    if (!this.station.client.connected) throw httpError(409, "Keine Verbindung zur Zentrale");
    const { ways } = findWays(this.layout, from, to);
    if (!ways.length) throw httpError(409, `Kein Weg von „${names[0]}“ nach „${names[1]}“`);
    const way = key === undefined ? ways[0]! : ways.find((w) => wayKey(w) === key) ?? (() => { throw httpError(409, "Das Gleisbild wurde inzwischen geändert. Bitte den Weg neu wählen."); })();
    const live = this.station.snapshot();
    const draft = { from, to, steps: way.steps, blocks: way.blocks, signals: way.signals };
    const secured = unwatchedBlocks(this.layout, draft, live).length === 0;
    const id = `live-${Date.now().toString(36)}-${++this.liveCount}`;
    const route = buildRoute(id, routeName(this.layout, from, to, []), draft, secured);
    const entry = { route, shown: { id, name: route.name, from, to, secured, steps: way.steps, passes: way.passes.map((p): [string, number] => [p.tile.id, p.path]) } };
    const byHand = withoutAddress(this.layout, way.steps).map((t) => t.label ?? `Weiche in Spalte ${t.x + 1}, Zeile ${t.y + 1}`);
    if (secured) {
      this.il.offer(route);
      this.live.set(id, entry);
      const out = this.tryRequestRoute(id);
      if (!out.ok) { this.live.delete(id); this.il.forget(id); throw httpError(409, out.reason); }
      this.station.notify();
      return { ok: true, id, secured, byHand };
    }
    const held = this.il.lockedBlocks();
    for (const b of guardedBlocks(this.layout, draft).map(block)) {
      if (held.has(b.id)) throw httpError(409, `Block „${b.name}“ gehört zu einer gesicherten Fahrstraße`);
      if (b.id !== from && blockOccupied(this.layout, b, live) === true) throw httpError(409, `Block „${b.name}“ ist besetzt`);
    }
    if (!way.steps.length) throw httpError(409, "Auf diesem Weg liegt keine Weiche, es ist nichts zu stellen");
    if (way.steps.some((s) => this.il.lockedBy(s.tileId))) throw httpError(409, "Eine Weiche des Wegs ist durch eine gesicherte Fahrstraße verriegelt");
    this.runList(route);
    // Der neueste Weg gilt: Ältere, die ihn berühren, sind damit überholt.
    const tiles = new Set(entry.shown.passes.map(([t]) => t));
    for (const [other, l] of this.live) if (!l.shown.secured && l.shown.passes.some(([t]) => tiles.has(t))) this.live.delete(other);
    this.live.set(id, entry);
    this.station.notify();
    return { ok: true, id, secured, byHand };
  }

  /** Nimmt einen ungesicherten Weg aus der Anzeige; die Weichen bleiben, wie sie sind. Gesicherte werden aufgelöst. */
  clearLive(id: string) {
    const l = this.live.get(id) ?? (() => { throw httpError(404, "Dieser Weg ist nicht mehr gestellt"); })();
    if (l.shown.secured) return this.releaseRoute(id);
    this.live.delete(id);
    this.station.notify();
    return { ok: true };
  }

  /** Starts a route; switching continues in the background, progress is part of the state. */
  runRoute(id: string) {
    const route = this.layout.routes.find((r) => r.id === id) ?? (() => { throw httpError(404, "Fahrstraße nicht gefunden"); })();
    // A secured route goes through the interlocking (occupancy, locking, signal last); as a plain list it would skip all of that.
    if (isSafeRoute(this.layout, route)) throw httpError(409, "Gesicherte Fahrstraße: bitte über die Sicherung anfordern, nicht als Schaltliste");
    const locked = route.steps.find((s) => this.il.lockedBy(s.tileId));
    if (locked) throw httpError(409, "Ein Feld der Fahrstraße ist durch eine gesicherte Fahrstraße verriegelt");
    return this.runList(route);
  }

  /** Schaltet die Felder einer Liste nacheinander, ohne Sicherung. */
  private runList(route: Route) {
    if (this.routeRun?.running) throw httpError(409, "Es wird gerade eine Fahrstraße gestellt");
    if (!this.station.client.connected) throw httpError(409, "Keine Verbindung zur Zentrale");
    const commands = routeCommands(this.layout, route);
    if (commands.length === 0) throw httpError(409, "Die Fahrstraße enthält keine verknüpften Felder");
    for (const c of commands) this.assertAddressFree(c.type, c.address); // another tile may show the same turnout
    const run: RouteRun = (this.routeRun = { routeId: route.id, done: 0, total: commands.length, running: true });
    this.station.notify();
    const finished = this.enqueue(commands, (done) => { run.done = done; this.station.notify(); })
      .catch((e: Error) => { run.error = e.message; })
      .then(() => { run.running = false; this.station.notify(); });
    return { ok: true, total: commands.length, finished };
  }
}

/** Prüft eine Block-Kennung aus einer Anfrage. */
const blockId = (v: unknown, what: string) => (typeof v === "string" && v ? v : (() => { throw httpError(400, `${what} fehlt`); })());

export function registerLayoutRoutes(app: FastifyInstance, box: SignalBox) {
  app.get("/api/layout", async () => box.get());
  app.put("/api/layout", async (req) => box.save(req.body));
  app.post<{ Params: { id: string }; Body: { state: number } }>("/api/layout/tile/:id/set", async (req) => box.setTile(req.params.id, Number(req.body?.state)));
  app.post<{ Body: { from?: unknown; to?: unknown; way?: unknown } }>("/api/live-routes", async (req) =>
    box.requestLive(blockId(req.body?.from, "Start"), blockId(req.body?.to, "Ziel"), typeof req.body?.way === "string" ? req.body.way : undefined));
  app.post<{ Params: { id: string } }>("/api/live-routes/:id/clear", async (req) => box.clearLive(req.params.id));
  app.get("/api/interlocking", async () => box.routeStates());
  app.post<{ Params: { id: string } }>("/api/interlocking/:id/request", async (req) => box.requestRoute(req.params.id));
  app.post<{ Params: { id: string }; Body: { force?: boolean } }>("/api/interlocking/:id/release", async (req) => box.releaseRoute(req.params.id, req.body?.force === true));
  app.post<{ Params: { id: string } }>("/api/layout/route/:id/run", async (req) => {
    const { total } = box.runRoute(req.params.id);
    return { ok: true, total };
  });
}
