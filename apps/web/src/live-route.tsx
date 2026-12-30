import { useEffect, useMemo, useRef, useState } from "react";
import { blockOccupied, isSwitchable, stateName, tileState, type Layout, type Tile } from "@openstellwerk/protocol/layout";
import { findWays, guardedBlocks, otherBranch, unwatchedBlocks, wayKey, withoutAddress } from "@openstellwerk/protocol/route-finder";
import { api, type LiveRoute, type StationState } from "./api";
import { UiIcon } from "./ui-icon";
import { LiveGlow, trackNear, useSameLayout, WayOverlay } from "./way-overlay";

type Run = (p: Promise<unknown>) => Promise<void>;
const tileName = (t: Tile) => t.label || (t.address !== undefined ? `Weiche ${t.address}` : `Weiche in Spalte ${t.x + 1}, Zeile ${t.y + 1}`);

/**
 * „Von – Nach“ im Stellwerk: Start- und Zielblock antippen, der Weg wird gesucht, gezeigt und auf Knopfdruck gestellt.
 * Den Weg berechnet und prüft der Server noch einmal selbst. `plan` steuert das Gleisbild, solange gewählt wird.
 */
export function useLiveRoute(state: StationState, run: Run, fresh: boolean) {
  const layout = useSameLayout(state.layout);
  const [on, setOn] = useState(false);
  const [from, setFrom] = useState<string>();
  const [to, setTo] = useState<string>();
  const [pick, setPick] = useState(0);
  const [note, setNote] = useState<string>();
  const [busy, setBusy] = useState(false);
  const search = useMemo(() => (layout && on && from && to ? findWays(layout, from, to) : undefined), [layout, on, from, to]);
  // Auswahl und ganzer Plan sollen zugleich auf den Bildschirm passen.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (on) box.current?.scrollIntoView({ block: "start" }); }, [on]);
  const blocks = layout?.blocks ?? [];
  const live = state.liveRoutes ?? [];
  const usable = !!layout && blocks.length > 1;
  const ways = search?.ways ?? [];
  const way = ways[Math.min(pick, ways.length - 1)];
  const name = (id?: string) => blocks.find((b) => b.id === id)?.name ?? "?";
  const choose = (a?: string, b?: string) => { setFrom(a); setTo(b); setPick(0); setNote(undefined); };
  const close = () => { setOn(false); choose(); };
  const open = () => { setOn(true); choose(); };

  const other = (tileId: string) => {
    const i = otherBranch(ways, ways.indexOf(way!), tileId);
    if (i === undefined) setNote("Über den anderen Zweig führt kein Weg zum Ziel."); else { setPick(i); setNote(undefined); }
  };
  const tap = (x: number, y: number, hit?: Tile) => {
    const t = layout && trackNear(layout, x, y, hit);
    if (!t) return;
    if (way && isSwitchable(t) && t.kind !== "signal" && way.steps.some((s) => s.tileId === t.id)) { other(t.id); return; }
    const block = blocks.find((b) => b.tileIds.includes(t.id));
    if (!block) setNote("Dieses Gleis gehört zu keinem Block.");
    else if (!from) choose(block.id);
    else if (block.id === from) choose();
    else choose(from, block.id);
  };

  const open_ = layout && way && from && to ? unwatchedBlocks(layout, { from, to, steps: way.steps, blocks: way.blocks }, state) : [];
  // Im Startblock darf der Zug stehen, sonst nirgends auf dem Weg.
  const taken = layout && way && from && to ? guardedBlocks(layout, { from, to, steps: way.steps, blocks: way.blocks }).filter((id) => id !== from && blockOccupied(layout, blocks.find((b) => b.id === id)!, state) === true) : [];
  const byHand = layout && way ? withoutAddress(layout, way.steps) : [];
  const set = async () => {
    setBusy(true);
    await run(api("POST", "/api/live-routes", { from, to, way: wayKey(way!) }).then(close));
    setBusy(false);
  };

  const select = (label: string, value: string | undefined, change: (id?: string) => void) => (
    <label>{label}
      <select aria-label={label} value={value ?? ""} onChange={(e) => change(e.target.value || undefined)}>
        <option value="">– antippen –</option>
        {blocks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </label>
  );
  const button = usable && !on ? <button type="button" className="labeled-icon live-open" data-use="von-nach" title="Start und Ziel im Gleisbild antippen, der Weg wird gesucht und gestellt" onClick={open}><UiIcon name="way" />Von – Nach</button> : null;
  const bar = usable && on ? (
    <div ref={box} className="live-bar panel" role="group" aria-label="Weg von – nach stellen" data-use="von-nach-auswahl">
      <p className="live-ask" role="status">
        <strong>{!from ? "Von: Startblock antippen" : !to ? `Von ${name(from)} nach: Zielblock antippen` : way ? `${name(from)} nach ${name(to)}` : `Kein Weg von ${name(from)} nach ${name(to)}`}</strong>
        {way && way.blocks.length > 0 && <span className="hint"> über {way.blocks.map(name).join(", ")}</span>}
        {search && !way && <span className="hint warn"> {search.turn ? "Der Zug müsste unterwegs die Richtung wechseln." : "Das Gleis ist nicht durchgehend verbunden."}</span>}
        {note && <span className="hint warn"> {note}</span>}
      </p>
      <div className="live-pick">
        {select("Von", from, (id) => choose(id, id === to ? undefined : to))}
        {select("Nach", to, (id) => choose(from, id))}
        {way && ways.length > 1 && <button type="button" onClick={() => { setPick((ways.indexOf(way) + 1) % ways.length); setNote(undefined); }}>Anderer Weg ({ways.indexOf(way) + 1} von {ways.length})</button>}
      </div>
      {taken.length > 0 && <p className="hint warn" role="alert">Besetzt: {taken.map(name).join(", ")}. Der Weg lässt sich erst stellen, wenn dort frei ist.</p>}
      {!way && <p className="hint">Im Gleisbild antippen oder oben aus den Listen wählen.</p>}
      {way && open_.length === 0 && taken.length === 0 && <p className="hint">Alle Blöcke haben Melder: Der Weg wird geprüft, verriegelt und löst sich nach der Fahrt von selbst auf.</p>}
      {way && open_.length > 0 && <p className="hint warn">Nur Weichen, ohne Sicherung: {open_.map((b) => b.name).join(", ")} {open_.length === 1 ? "hat" : "haben"} keinen Melder. Prüfe selbst, ob der Weg frei ist.</p>}
      {byHand.length > 0 && <p className="hint warn">Von Hand stellen: {byHand.map((t) => `${tileName(t)} auf „${stateName(t, way!.steps.find((s) => s.tileId === t.id)!.state)}“`).join(", ")}.</p>}
      <div className="row tight">
        <button type="button" className="active live-set" data-use="von-nach-stellen" disabled={!way || busy || !fresh || taken.length > 0} onClick={() => void set()}>{open_.length > 0 ? "Weichen stellen" : "Stellen"}</button>
        <button type="button" onClick={close}>Abbrechen</button>
      </div>
    </div>
  ) : null;

  const steps = way ? way.steps : [];
  const plan = usable && on && layout ? {
    onCell: tap,
    whole: true, // Start und Ziel müssen ohne Rollen erreichbar sein
    overlay: <WayOverlay layout={layout} from={from} to={to ? [to] : []} between={[]} ways={way ? [way] : []} steps={steps} ends={search && !way ? search.ends : []} />,
  } : undefined;
  const glow = layout && live.length > 0 ? <LiveGlow layout={layout} routes={live} /> : undefined;
  return { button, bar, plan, glow, live };
}

/** Stand eines nur mit Weichen gestellten Wegs, so wie die Weichen ihn melden */
export function liveStatus(layout: Layout, r: Pick<LiveRoute, "steps">, state: Parameters<typeof tileState>[1], moving: boolean): "wird gestellt …" | "gestellt" | "verstellt" {
  const off = r.steps.some((s) => { const t = layout.tiles.find((x) => x.id === s.tileId), is = t && tileState(t, state); return is !== undefined && is !== s.state; });
  return moving ? "wird gestellt …" : off ? "verstellt" : "gestellt";
}
