import { activePaths, cameraZone, CENTER, hasTrack, isSwitchable, stateCount, tileCommands, tilePaths, type Block, type Dir, type Layout, type LayoutLiveState, type Route, type RouteStep, type Tile } from "./layout.js";

/*
 * Sucht im Gleisbild die Wege von Block zu Block samt Weichenlagen, für den Fahrstraßen-Editor und für „Von – Nach“ im Stellwerk.
 * Reine Rechnung; Server und Browser kommen so auf denselben Weg.
 */

/** Richtungen 0..7 als Schritte im Raster (y nach unten) */
const VEC: [number, number][] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

/** Ein überfahrenes Feld: welches Gleis darin (Index in tilePaths) und in welcher Richtung */
interface Pass { tile: Tile; path: number; enter: Dir; exit: Dir }
export interface Way {
  passes: Pass[];
  /** Weichen in Fahrtrichtung */
  steps: RouteStep[];
  /** Blöcke dazwischen in Fahrtrichtung */
  blocks: string[];
  /** Signale in Fahrtrichtung vor dem Zielblock, das erste ist das Startsignal */
  signals: string[];
}
export interface WayResult { ways: Way[]; /** Felder, an denen das Gleis vom Start aus im Nichts endet (nur, wenn es keinen Weg gibt) */ ends: string[]; /** kein Weg, aber mit Umkehren unterwegs käme der Zug hin */ turn: boolean }

const MAX_WAYS = 12, MAX_TRIES = 60_000;
const isTurnout = (t: Tile) => isSwitchable(t) && t.kind !== "signal";

class Track {
  private at = new Map<string, Tile>();
  private blocks = new Map<string, string>();
  constructor(readonly layout: Layout) {
    for (const t of layout.tiles) if (hasTrack(t)) this.at.set(`${t.x},${t.y}`, t);
    for (const b of layout.blocks ?? []) for (const id of b.tileIds) this.blocks.set(id, b.id);
  }
  blockOf(t: Tile) { return this.blocks.get(t.id); }
  /** Feld hinter dem Rand `exit`, wenn dort ein Gleis anschließt */
  next(t: Tile, exit: Dir): { tile: Tile; enter: Dir } | undefined {
    if (exit === CENTER) return undefined;
    const tile = this.at.get(`${t.x + VEC[exit]![0]},${t.y + VEC[exit]![1]}`);
    const enter = (exit + 4) % 8;
    return tile && tilePaths(tile).some((p) => p.includes(enter)) ? { tile, enter } : undefined;
  }
  /** Alle Fahrwege durch ein Feld ab dem Rand `enter` */
  through(tile: Tile, enter: Dir): Pass[] {
    return tilePaths(tile).flatMap(([a, b], path) => (a === enter ? [{ tile, path, enter, exit: b }] : b === enter ? [{ tile, path, enter, exit: a }] : []));
  }
}

/** Stellung, in der das Gleis `path` einer Weiche befahrbar ist */
const stateFor = (t: Tile, path: number) => Array.from({ length: stateCount(t) }, (_, s) => s).find((s) => activePaths(t, s).includes(path)) ?? 0;

/** Rot 0 = Signal gilt für Fahrten nach Osten usw. */
const facing = (p: Pass) => p.tile.kind === "signal" && p.tile.rot % 8 === p.exit;

function describe(track: Track, passes: Pass[], from: string, to: string): Way {
  const blocks: string[] = [];
  for (const p of passes) { const b = track.blockOf(p.tile); if (b && b !== from && b !== to && !blocks.includes(b)) blocks.push(b); }
  // Das Ausfahrsignal kann im Startblock vor dem gefundenen Anfang stehen: rückwärts suchen, bis zur ersten Weiche.
  const signals: string[] = [];
  let back: Pass | undefined = passes[0];
  for (let n = 0; back && n < 200; n++) {
    const before = track.next(back.tile, back.enter);
    if (!before || track.blockOf(before.tile) !== from || isTurnout(before.tile)) break;
    const q = track.through(before.tile, before.enter)[0];
    if (!q) break;
    back = { tile: q.tile, path: q.path, enter: q.exit, exit: q.enter };
    if (facing(back)) { signals.push(back.tile.id); break; }
  }
  for (const p of passes) if (facing(p) && track.blockOf(p.tile) !== to && !signals.includes(p.tile.id)) signals.push(p.tile.id);
  return { passes, steps: passes.filter((p) => isTurnout(p.tile)).map((p) => ({ tileId: p.tile.id, state: stateFor(p.tile, p.path) })), blocks, signals };
}

export const wayKey = (w: Pick<Way, "steps" | "blocks">) => `${w.blocks.join(">")}|${w.steps.map((s) => `${s.tileId}=${s.state}`).join(",")}`;

/** Wege von Block zu Block, der kürzeste zuerst. Kein Feld und kein Block kommt zweimal vor; Kreuzungen dürfen beidseitig befahren werden. */
export function findWays(layout: Layout, from: string, to: string): WayResult {
  const track = new Track(layout);
  const startBlock = layout.blocks?.find((b) => b.id === from);
  if (!startBlock || !layout.blocks!.some((b) => b.id === to)) return { ways: [], ends: [], turn: false };
  const inStart = layout.tiles.filter((t) => startBlock.tileIds.includes(t.id) && hasTrack(t));
  // Der Zug steht auf dem Gleis, nicht auf der Weiche: Weichen am Rand des Startblocks gehören damit zum Weg.
  const plain = inStart.filter((t) => !isTurnout(t));
  const starts = (plain.length ? plain : inStart).flatMap((t) => tilePaths(t).flatMap(([a, b], path) => [{ tile: t, path, enter: a, exit: b }, { tile: t, path, enter: b, exit: a }])).filter((p) => p.exit !== CENTER);

  // Von wo aus ist das Ziel überhaupt erreichbar? Das hält die Suche auch in großen Bahnhöfen klein.
  const id = (t: Tile, enter: Dir) => `${t.id}/${enter}`;
  const before = new Map<string, Set<string>>();
  const known = new Set<string>();
  const goal: string[] = [];
  const ends = new Set<string>();
  const queue: { tile: Tile; enter: Dir }[] = [];
  const visit = (p: Pass, via?: string) => {
    const n = track.next(p.tile, p.exit);
    if (!n) { if (p.exit !== CENTER) ends.add(p.tile.id); return; }
    const k = id(n.tile, n.enter);
    if (via) (before.get(k) ?? before.set(k, new Set()).get(k)!).add(via);
    if (known.has(k)) return;
    known.add(k);
    if (track.blockOf(n.tile) === to) goal.push(k);
    queue.push(n);
  };
  for (const p of starts) visit(p);
  for (let i = 0; i < queue.length; i++) for (const p of track.through(queue[i]!.tile, queue[i]!.enter)) visit(p, id(queue[i]!.tile, queue[i]!.enter));
  const useful = new Set(goal);
  for (const k of useful) for (const b of before.get(k) ?? []) useful.add(b);

  interface Node { pass: Pass; prev?: Node; block?: string; left: boolean }
  const chain = (n: Node) => { const out: Pass[] = []; for (let x: Node | undefined = n; x; x = x.prev) out.unshift(x.pass); return out; };
  const visited = (n: Node, p: Pass) => { for (let x: Node | undefined = n; x; x = x.prev) if (x.pass.tile.id === p.tile.id && (x.pass.path === p.path || !p.tile.kind.startsWith("crossing"))) return true; return false; };
  const hadBlock = (n: Node, b: string) => { for (let x: Node | undefined = n; x; x = x.prev) if (x.block === b) return true; return false; };
  const found = new Map<string, Way>();
  let layer: Node[] = starts.map((pass) => ({ pass, block: from, left: false }));
  let tries = 0;
  while (layer.length && found.size < MAX_WAYS && tries < MAX_TRIES) {
    const nextLayer: Node[] = [];
    for (const n of layer) {
      const step = track.next(n.pass.tile, n.pass.exit);
      if (!step || !useful.has(id(step.tile, step.enter))) continue;
      const b = track.blockOf(step.tile);
      const left = n.left || b !== from;
      const arrived = left && b === to;
      if (!arrived && b && b !== n.block && hadBlock(n, b)) continue;
      for (const pass of track.through(step.tile, step.enter)) {
        if (++tries > MAX_TRIES) break;
        if (visited(n, pass) && !(arrived && from === to)) continue; // Umlauf: endet, wo er begann
        const node: Node = { pass, prev: n, block: b ?? n.block, left };
        if (arrived) {
          // Weichen am Anfang des Zielblocks gehören noch zum Weg, bis der Zug auf dem Gleis steht.
          const on = isTurnout(step.tile) ? track.next(step.tile, pass.exit) : undefined;
          if (!on || track.blockOf(on.tile) !== to) {
            const way = describe(track, chain(node), from, to);
            const key = wayKey(way);
            if (!found.has(key) && found.size < MAX_WAYS) found.set(key, way);
            continue;
          }
        }
        nextLayer.push(node);
      }
    }
    layer = nextLayer;
  }
  if (found.size) return { ways: [...found.values()], ends: [], turn: false };
  // Verbunden, wenn man an jedem Feld umkehren dürfte?
  const reached = new Set(inStart.map((t) => t.id)), todo = [...inStart];
  for (let t = todo.pop(); t; t = todo.pop()) for (const d of new Set(tilePaths(t).flat())) {
    const n = track.next(t, d)?.tile;
    if (n && !reached.has(n.id)) { reached.add(n.id); todo.push(n); }
  }
  return { ways: [], ends: [...ends], turn: layout.tiles.some((t) => reached.has(t.id) && track.blockOf(t) === to) };
}

/** Derselbe Weg in Gegenrichtung (mit den Signalen dieser Richtung). */
export function reverseWay(layout: Layout, way: Way, from: string, to: string): Way {
  return describe(new Track(layout), [...way.passes].reverse().map((p) => ({ tile: p.tile, path: p.path, enter: p.exit, exit: p.enter })), to, from);
}

/** Der nächste Weg, der diese Weiche anders befährt (oder sie überhaupt befährt); undefined, wenn es keinen gibt. */
export function otherBranch(ways: Way[], current: number, tileId: string): number | undefined {
  const at = (w?: Way) => w?.steps.find((s) => s.tileId === tileId)?.state;
  const now = at(ways[current]);
  for (let k = 1; k < ways.length; k++) { const i = (current + k) % ways.length, s = at(ways[i]); if (s !== undefined && s !== now) return i; }
  return undefined;
}

export interface RouteDraft { from: string; to: string; steps: RouteStep[]; blocks: string[]; signals: string[] }

/** Alle Blöcke, die die Sicherung bei diesem Entwurf prüft: auch die, in denen nur eine Weiche liegt (wie `blocksOf` im Stellwerk). */
export function guardedBlocks(layout: Layout, d: Pick<RouteDraft, "from" | "to" | "steps" | "blocks">): string[] {
  const tiles = new Set(d.steps.map((s) => s.tileId));
  return [...new Set([d.from, ...d.blocks, d.to, ...(layout.blocks ?? []).filter((b) => b.tileIds.some((t) => tiles.has(t))).map((b) => b.id)])];
}

/** Meldet in diesem Block etwas, ob er belegt ist? Kamerazonen, die nur Loks erkennen, sagen darüber nichts. */
export const blockWatched = (layout: Layout, block: Block, live: LayoutLiveState): boolean =>
  layout.tiles.some((t) => t.feedback && block.tileIds.includes(t.id) && cameraZone(t, live)?.mode !== "identity" && !(t.feedback.bus === "camera" && !t.feedback.zone));

/** Blöcke auf dem Weg ohne Melder. Mit nur einem davon lehnt die Sicherung jede Anforderung ab. */
export function unwatchedBlocks(layout: Layout, d: Pick<RouteDraft, "from" | "to" | "steps" | "blocks">, live: LayoutLiveState): Block[] {
  return guardedBlocks(layout, d).flatMap((id) => { const b = layout.blocks?.find((q) => q.id === id); return b && !blockWatched(layout, b, live) ? [b] : []; });
}

/** Gesichert: mit Blöcken und Signalen. Ungesichert: reine Schaltliste der Weichen, der Weg ist nur vermerkt. */
export function buildRoute(id: string, name: string, d: RouteDraft, secure: boolean): Route {
  const turnouts = d.steps, between = d.blocks.filter((b) => b !== d.from && b !== d.to);
  const blocks = between.length ? { blocks: between } : {};
  if (!secure) return { id, name, steps: turnouts, way: { from: d.from, to: d.to, ...blocks } };
  return { id, name, steps: [...turnouts, ...d.signals.map((tileId) => ({ tileId, state: 1 }))], from: d.from, to: d.to, ...blocks, ...(d.signals[0] ? { signal: d.signals[0] } : {}) };
}

export const endsOf = (r: Route): { from?: string; to?: string; blocks: string[] } => ({ from: r.from ?? r.way?.from, to: r.to ?? r.way?.to, blocks: r.blocks ?? r.way?.blocks ?? [] });

/** Schon vorhandene Fahrstraße mit gleichem Start, Ziel und gleichen Weichenlagen */
export function sameRoute(layout: Layout, d: Pick<RouteDraft, "from" | "to" | "steps">, except?: string): Route | undefined {
  const turnout = new Set(layout.tiles.filter(isTurnout).map((t) => t.id));
  const key = (steps: RouteStep[]) => steps.filter((s) => turnout.has(s.tileId)).map((s) => `${s.tileId}=${s.state}`).sort().join();
  return layout.routes.find((r) => { const e = endsOf(r); return r.id !== except && e.from === d.from && e.to === d.to && key(r.steps) === key(d.steps); });
}

/** Weichen auf dem Weg, die mangels Adresse nicht gestellt werden können */
export const withoutAddress = (layout: Layout, steps: RouteStep[]): Tile[] =>
  steps.flatMap((s) => { const t = layout.tiles.find((x) => x.id === s.tileId); return t && tileCommands(t, s.state).length === 0 ? [t] : []; });

/** „Gleis 1 nach Nord“, bei Bedarf gekürzt und nummeriert */
export function routeName(layout: Layout, from: string, to: string, taken: Iterable<string>): string {
  const name = (id: string) => layout.blocks?.find((b) => b.id === id)?.name ?? "?";
  const used = new Set(taken);
  const full = from === to ? `${name(from)} Umlauf` : `${name(from)} nach ${name(to)}`;
  for (let n = 1; ; n++) {
    const end = n > 1 ? ` (${n})` : "";
    const s = full.slice(0, 40 - end.length).trimEnd() + end;
    if (!used.has(s)) return s;
  }
}
