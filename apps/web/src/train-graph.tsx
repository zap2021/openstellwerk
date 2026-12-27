import { memo, useEffect, useMemo, useRef, useState } from "react";
import { blockOrder, timeOfDay, trainGraph, type ClockState, type GraphConflict, type Train, type Trip } from "@openstellwerk/timetable";
import type { Layout } from "@openstellwerk/protocol/layout";
import { useModelTime } from "./model-time";

type Hours = 2 | 6 | 24;
const HOURS: Hours[] = [2, 6, 24];
const PX_PER_MIN: Record<Hours, number> = { 2: 9, 6: 3, 24: 1.2 };
const GRID_MIN: Record<Hours, number> = { 2: 10, 6: 30, 24: 60 };
const ROW = 44, HEAD = 26, COLORS = 6, MAX_LISTED = 8;

/** Fenster in Minuten: ein Viertel vor jetzt, immer innerhalb des Tages. */
export function timeWindow(now: number, hours: Hours): [number, number] {
  const len = hours * 60;
  const start = Math.max(0, Math.min(1440 - len, Math.round(now - len / 4)));
  return [start, start + len];
}

/** Gemerkte Reihenfolge, um neue Blöcke ergänzt und um gelöschte bereinigt. */
export function mergeOrder(stored: string[] | undefined, suggested: string[]): string[] {
  if (!stored) return suggested;
  return [...stored.filter((b) => suggested.includes(b)), ...suggested.filter((b) => !stored.includes(b))];
}

const KEY = "openstellwerk.trainGraphOrder";
const loadOrder = (): string[] | undefined => {
  try { const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined; } catch { return undefined; }
};
const saveOrder = (order: string[] | undefined) => { try { if (order) localStorage.setItem(KEY, JSON.stringify(order)); else localStorage.removeItem(KEY); } catch { /* private mode */ } };

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export function conflictText(c: GraphConflict, train: (id: string) => string, block: (id: string) => string): string {
  if (c.kind === "jump") return `${hhmm(c.start)}: ${train(c.trainIds[0]!)} startet in ${block(c.blockId)}, steht aber in ${block(c.standsIn ?? "")}`;
  return `${hhmm(c.start)} bis ${hhmm(c.end)}: ${c.trainIds.map(train).join(" und ")} gleichzeitig in ${block(c.blockId)}`;
}

interface Props {
  trips: Trip[]; trains: Train[]; layout?: Layout; clock: ClockState; serverNow?: number;
  /** Linie angetippt; ohne `onPick` ist das Bild nur zum Ansehen */
  onPick?: (tripId: string) => void;
}

/** Bildfahrplan: waagerecht die Zeit, senkrecht die Blöcke, jede Linie ein Zug. */
export function TrainGraph({ trips, trains, layout, clock, serverNow, onPick }: Props) {
  const model = useModelTime(clock, serverNow);
  const now = Math.floor(timeOfDay(model) / 60);
  const [hours, setHours] = useState<Hours>(2);
  const [stored, setStored] = useState(loadOrder);
  const [sorting, setSorting] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const pick = useStable(onPick);

  // Der Zustand vom Server kommt mehrmals je Sekunde neu an; gerechnet wird nur, wenn sich am Fahrplan etwas geändert hat.
  const signature = JSON.stringify([
    trips, trains.map((t) => [t.id, t.number ?? t.name]), (layout?.blocks ?? []).map((b) => [b.id, b.name]), (layout?.routes ?? []).map((r) => [r.id, r.from, r.to]),
  ]);
  const data = useMemo(() => {
    const blocks = new Map((layout?.blocks ?? []).map((b) => [b.id, b.name]));
    const names = new Map(trains.map((t) => [t.id, t.number ?? t.name]));
    const known = trips.filter((t) => names.has(t.trainId));
    const graph = trainGraph(known, layout?.routes ?? [], [...blocks.keys()]);
    return { blocks, names, graph, suggested: blockOrder(known, layout?.routes ?? [], [...blocks.keys()]), missing: trips.filter((t) => !names.has(t.trainId) || graph.skipped.includes(t.id)).sort((a, b) => a.departure - b.departure).map((t) => `${hhmm(t.departure)} ${names.get(t.trainId) ?? "?"}`) };
  }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps

  // Das Fenster rückt in Schritten nach, nicht mit jeder Sekunde
  const [from, to] = timeWindow(Math.floor(now / 10) * 10, hours);
  const storedKey = stored?.join();
  const order = useMemo(() => mergeOrder(stored, data.suggested), [storedKey, data]); // eslint-disable-line react-hooks/exhaustive-deps
  const train = (id: string) => data.names.get(id) ?? "?";
  const block = (id: string) => data.blocks.get(id) ?? "?";
  const conflicts = data.graph.conflicts.filter((c) => c.end >= from && c.start <= to);

  const drawn = data.graph.legs.length > 0; // die Fahrten kommen erst nach dem ersten Bild
  useEffect(() => {
    const s = scroller.current;
    if (s) s.scrollLeft = (now - from) * PX_PER_MIN[hours] - s.clientWidth / 4;
  }, [hours, from, drawn]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!drawn && !data.missing.length) return null;
  const move = (i: number, by: number) => {
    const next = [...order];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    saveOrder(next); setStored(next);
  };
  return (
    <section className="panel train-graph" aria-label="Bildfahrplan">
      <div className="head">
        <h2>Bildfahrplan</h2>
        <div className="throttle-keys" role="group" aria-label="Zeitfenster">
          {HOURS.map((h) => <button key={h} type="button" className={h === hours ? "active" : ""} aria-pressed={h === hours} onClick={() => setHours(h)}>{h} h</button>)}
        </div>
        <button type="button" className={sorting ? "active" : ""} aria-pressed={sorting} onClick={() => setSorting(!sorting)}>Blöcke ordnen</button>
        {sorting && stored && <button type="button" onClick={() => { saveOrder(undefined); setStored(undefined); }}>Vorschlag</button>}
      </div>
      <div className="graph-frame">
        <ol className={`graph-blocks${sorting ? " sorting" : ""}`} style={{ paddingTop: HEAD }}>
          {order.map((b, i) => (
            <li key={b} style={{ height: ROW }}>
              <span title={block(b)}>{block(b)}</span>
              {sorting && <>
                <button type="button" disabled={i === 0} aria-label={`${block(b)} nach oben`} onClick={() => move(i, -1)}>↑</button>
                <button type="button" disabled={i === order.length - 1} aria-label={`${block(b)} nach unten`} onClick={() => move(i, 1)}>↓</button>
              </>}
            </li>
          ))}
        </ol>
        <div className="graph-scroll" ref={scroller} tabIndex={0} role="group" aria-label="Zeitachse, seitlich scrollbar">
          <Picture data={data} order={order} from={from} to={to} hours={hours} pick={onPick ? pick : undefined} />
          {now >= from && now <= to && <i className="graph-now" style={{ left: (timeOfDay(model) / 60 - from) * PX_PER_MIN[hours] }} aria-hidden="true" />}
        </div>
      </div>
      {conflicts.length === 0
        ? <p className="hint">Keine Konflikte gefunden. Fahrzeiten ohne Angabe sind geschätzt (gestrichelt).</p>
        : <>
          <p className="graph-warn"><strong>Mögliche Konflikte</strong></p>
          <ul className="graph-conflicts">
            {conflicts.slice(0, MAX_LISTED).map((c) => <li key={`${c.kind}${c.blockId}${c.start}${c.trainIds.join()}`}>{conflictText(c, train, block)}</li>)}
          </ul>
          {conflicts.length > MAX_LISTED && <p className="hint">und {conflicts.length - MAX_LISTED} weitere in diesem Zeitfenster</p>}
        </>}
      {data.missing.length > 0 && <p className="hint warn">Nicht im Bild: {data.missing.slice(0, MAX_LISTED).join(", ")}{data.missing.length > MAX_LISTED ? ` und ${data.missing.length - MAX_LISTED} weitere` : ""}. Zug, Fahrstraße, Start- oder Zielblock fehlt.</p>}
    </section>
  );
}

/** Gleichbleibende Funktion, die immer die neueste Fassung aufruft. */
function useStable(fn?: (id: string) => void): (id: string) => void {
  const ref = useRef(fn);
  ref.current = fn;
  return useRef((id: string) => ref.current?.(id)).current;
}

interface Data { blocks: Map<string, string>; names: Map<string, string>; graph: ReturnType<typeof trainGraph> }

/** Das eigentliche Bild; bleibt unverändert, während nur die Uhr weiterläuft. */
const Picture = memo(function Picture({ data, order, from, to, hours, pick }: { data: Data; order: string[]; from: number; to: number; hours: Hours; pick?: (tripId: string) => void }) {
  const ppm = PX_PER_MIN[hours];
  const width = (to - from) * ppm, height = HEAD + order.length * ROW;
  const row = new Map(order.map((b, i) => [b, HEAD + i * ROW + ROW / 2]));
  const trains = [...data.names.keys()];
  const lane = (id: string) => ((trains.indexOf(id) % 3) - 1) * 5; // zwei Züge im selben Block liegen nicht genau aufeinander
  const color = (id: string) => `t${trains.indexOf(id) % COLORS}`;
  const x = (m: number) => (m - from) * ppm;
  const y = (b: string, id: string) => row.get(b)! + lane(id);
  const seen = <T extends { start: number; end: number }>(l: T[]) => l.filter((e) => e.end >= from && e.start <= to);
  const grid: number[] = [];
  for (let m = Math.ceil(from / GRID_MIN[hours]) * GRID_MIN[hours]; m <= to; m += GRID_MIN[hours]) grid.push(m);
  const labelled = new Map<string, number>();
  const tabbed = new Set<string>();
  const labels: { id: string; x: number; y: number }[] = []; // zuletzt gezeichnet, damit keine Linie einen Namen überdeckt
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      {grid.map((m) => <g key={m}><line className="grid" x1={x(m)} x2={x(m)} y1={HEAD - 6} y2={height} />{x(m) > 16 && x(m) < width - 16 && <text className="time" x={x(m)} y={14}>{hhmm(m)}</text>}</g>)}
      {order.map((b) => <line key={b} className="grid" x1={0} x2={width} y1={row.get(b)} y2={row.get(b)} />)}
      {seen(data.graph.conflicts).map((c, i) => (c.kind === "block"
        ? <rect key={i} className="conflict" x={x(Math.max(from, c.start))} width={Math.max(4, x(Math.min(to, c.end)) - x(Math.max(from, c.start)))} y={row.get(c.blockId)! - 13} height={26} rx={4} />
        : <circle key={i} className="conflict" cx={x(c.start)} cy={y(c.blockId, c.trainIds[0]!)} r={10} />))}
      {seen(data.graph.stays).map((s) => <line key={`${s.trainId}${s.start}`} className={`stay ${color(s.trainId)}`} x1={x(Math.max(from, s.start))} x2={x(Math.min(to, s.end))} y1={y(s.blockId, s.trainId)} y2={y(s.blockId, s.trainId)} />)}
      {seen(data.graph.legs).map((l) => {
        const p = { x1: x(l.start), y1: y(l.from, l.trainId), x2: x(l.end), y2: y(l.to, l.trainId) };
        const last = labelled.get(l.trainId);
        if (last === undefined || p.x1 - last > 110) {
          labelled.set(l.trainId, p.x1);
          labels.push({ id: l.trainId, x: (p.x1 + p.x2) / 2 + 7, y: (p.y1 + p.y2) / 2 + 4 });
        }
        const stop = pick && !tabbed.has(l.tripId);
        if (stop) tabbed.add(l.tripId);
        const name = `${hhmm(l.start)} ${data.names.get(l.trainId)}: ${data.blocks.get(l.from)} nach ${data.blocks.get(l.to)}`;
        return (
          <g key={`${l.tripId}${l.start}`} className={`${color(l.trainId)}${pick ? " pick" : ""}`} {...(pick ? {
            role: "button", tabIndex: stop ? 0 : -1, "aria-label": `${name}, bearbeiten`, onClick: () => pick(l.tripId),
            onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(l.tripId); } },
          } : {})}>
            <title>{name}</title>
            {pick && <line className="hit" {...p} />}
            <line className={`leg${l.assumed ? " assumed" : ""}`} {...p} />
          </g>
        );
      })}
      {labels.map((l) => <g key={`${l.id}${l.x}`} className={`name ${color(l.id)}`}><text x={l.x} y={l.y}>{data.names.get(l.id)}</text></g>)}
    </svg>
  );
});
