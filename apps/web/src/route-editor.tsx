import { useEffect, useMemo, useRef, useState } from "react";
import { CENTER, hasTrack, isSwitchable, stateCount, stateName, tileCommands, tilePaths, tileState, validateLayout, type Layout, type Route, type RouteStep, type Tile } from "@openstellwerk/protocol/layout";
import { api, type StationState } from "./api";
import { sure } from "./confirm";
import { Diagram } from "./layout";
import { buildRoute, endsOf, findWays, guardedBlocks, otherBranch, reverseWay, routeName, sameRoute, wayKey, withoutAddress, type RouteDraft, type Way } from "./route-finder";
import { TILE as S, VEC } from "./train-marks";
import { mayLeave, useUnsaved } from "./unsaved";
import { detectors } from "./zones";

type Run = (p: Promise<unknown>) => Promise<void>;
const newId = () => Math.random().toString(36).slice(2, 10);
const isTurnout = (t: Tile) => isSwitchable(t) && t.kind !== "signal";
const tileName = (t?: Tile) => (t ? t.label || (t.address !== undefined ? `Weiche ${t.address}` : `Weiche in Spalte ${t.x + 1}, Zeile ${t.y + 1}`) : "?");

/** Was gerade bearbeitet wird. Solange `manual` aus ist, bestimmen Start, Ziel und der gewählte Weg alles Weitere. */
interface Draft {
  id?: string;
  /** undefined: der Vorschlag gilt */
  name?: string;
  from?: string;
  to: string[];
  /** mehrere Ziele auf einmal */
  many: boolean;
  pick: number;
  both: boolean;
  /** undefined: gesichert, wenn alle Blöcke Melder haben */
  secure?: boolean;
  /** undefined: das gefundene Startsignal; "" = keines */
  signal?: string;
  manual: boolean;
  steps: RouteStep[];
  blocks: string[];
  /** Weichen, die nicht am Weg liegen, aber mitgestellt werden (Schutzweichen) */
  extra: RouteStep[];
}
const EMPTY: Draft = { to: [], many: false, pick: 0, both: false, manual: false, steps: [], blocks: [], extra: [] };

function openRoute(layout: Layout, r: Route): Draft {
  const { from, to, blocks } = endsOf(r);
  const turnouts = r.steps.filter((s) => { const t = layout.tiles.find((x) => x.id === s.tileId); return !!t && isTurnout(t); });
  const base: Draft = { ...EMPTY, id: r.id, name: r.name, from, to: to ? [to] : [], secure: !!(r.from || r.to), signal: r.signal ?? "", steps: turnouts, blocks };
  if (!from || !to) return { ...base, manual: true, secure: undefined };
  const has = (s: RouteStep) => turnouts.some((x) => x.tileId === s.tileId && x.state === s.state);
  const fits = findWays(layout, from, to).ways.map((w, pick) => ({ w, pick })).filter(({ w }) => w.steps.every(has) && w.blocks.every((b) => blocks.includes(b) || w.steps.some((s) => layout.blocks!.find((q) => q.id === b)!.tileIds.includes(s.tileId))));
  const best = fits.sort((a, b) => b.w.steps.length - a.w.steps.length)[0];
  if (!best || blocks.some((b) => !best.w.blocks.includes(b))) return { ...base, manual: true };
  return { ...base, pick: best.pick, extra: turnouts.filter((s) => !best.w.steps.some((x) => x.tileId === s.tileId)) };
}

/** Verwaltung → Fahrstraßen: Start und Ziel im Gleisbild antippen, der Weg samt Weichen wird gesucht. */
export function RoutesPage({ state, run, toLayout }: { state: StationState; run: Run; toLayout: () => void }) {
  const layout = state.layout;
  const blocks = layout?.blocks ?? [];
  const [draft, setDraft] = useState<Draft>();
  const [touched, setTouched] = useState(false);
  const [shown, setShown] = useState<string>();
  const [note, setNote] = useState<string>();
  const [tested, setTested] = useState(false);
  const [saved, setSaved] = useState<string>();
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useUnsaved(!!draft && touched);

  const target = draft?.to.length === 1 ? draft.to[0] : undefined;
  const search = useMemo(() => (layout && draft?.from && target && !draft.manual ? findWays(layout, draft.from, target) : undefined), [layout, draft?.from, target, draft?.manual]);
  const way = search?.ways[Math.min(draft?.pick ?? 0, search.ways.length - 1)];

  /** Alles, was „Übernehmen“ anlegen würde. */
  const result = useMemo(() => {
    if (!layout || !draft?.from || !draft.to.length) return { items: [], failed: [] as string[] };
    const items: { draft: RouteDraft; way?: Way }[] = [], failed: string[] = [];
    const add = (from: string, to: string, w: Way, extra: RouteStep[], signal?: string) => items.push({
      way: w,
      draft: { from, to, steps: [...w.steps, ...extra.filter((e) => !w.steps.some((s) => s.tileId === e.tileId))], blocks: w.blocks, signals: signal === undefined ? w.signals : signal ? [signal, ...w.signals.filter((s) => s !== signal)] : [] },
    });
    if (draft.manual) {
      const d = { from: draft.from, to: draft.to[0]!, steps: draft.steps, blocks: draft.blocks, signals: draft.signal ? [draft.signal] : [] };
      items.push({ draft: d });
      if (draft.both) items.push({ draft: { from: d.to, to: d.from, steps: d.steps, blocks: [...d.blocks].reverse(), signals: [] } });
      return { items, failed };
    }
    for (const to of draft.to) {
      const w = draft.many ? findWays(layout, draft.from, to).ways[0] : way;
      if (!w) { failed.push(to); continue; }
      add(draft.from, to, w, draft.many ? [] : draft.extra, draft.many ? undefined : draft.signal);
      if (draft.both && draft.from !== to) add(to, draft.from, reverseWay(layout, w, draft.from, to), draft.many ? [] : draft.extra);
    }
    return { items, failed };
  }, [layout, draft, way]);

  if (!layout) return null;
  const blockName = (id?: string) => blocks.find((b) => b.id === id)?.name ?? "?";
  const tile = (id: string) => layout.tiles.find((t) => t.id === id);
  const change = (p: Partial<Draft>) => { setDraft((d) => ({ ...(d ?? EMPTY), ...p })); setTouched(true); setNote(undefined); setTested(false); };
  /** Anderer Start oder anderes Ziel: Der alte Weg und sein Signal gelten nicht mehr. */
  const ends = (p: Partial<Draft>) => change({ pick: 0, signal: undefined, extra: [], secure: undefined, ...p });
  const leave = async (next: () => void) => { if (!touched || await mayLeave()) { setTouched(false); setNote(undefined); setTested(false); next(); } };
  const start = (from?: string) => leave(() => { setSaved(undefined); setDraft({ ...EMPTY, from }); });
  const edit = (r: Route) => leave(() => { setSaved(undefined); setDraft(openRoute(layout, r)); });

  /* ---------- Antippen im Gleisbild ---------- */
  const nearest = (x: number, y: number): Tile | undefined => {
    const all = layout.tiles.filter((t) => hasTrack(t) && Math.max(Math.abs(t.x - x), Math.abs(t.y - y)) <= 1);
    return all.sort((a, b) => (a.x - x) ** 2 + (a.y - y) ** 2 - (b.x - x) ** 2 - (b.y - y) ** 2)[0];
  };
  const tap = (x: number, y: number, hit?: Tile) => {
    const t = hit && hasTrack(hit) ? hit : nearest(x, y);
    if (!t) return;
    const block = blocks.find((b) => b.tileIds.includes(t.id));
    if (draft?.manual && isTurnout(t)) {
      const at = draft.steps.find((s) => s.tileId === t.id);
      change({ steps: !at ? [...draft.steps, { tileId: t.id, state: 0 }] : at.state + 1 < stateCount(t) ? draft.steps.map((s) => (s === at ? { ...s, state: s.state + 1 } : s)) : draft.steps.filter((s) => s !== at) });
      return;
    }
    if (draft && way && search && isTurnout(t) && !draft.many) { branch(t.id); return; }
    if (!block) { setNote("Dieses Gleis gehört zu keinem Block. Start und Ziel müssen Blöcke sein."); return; }
    if (!draft) { void start(block.id); return; }
    if (!draft.from) { ends({ from: block.id }); return; }
    if (draft.many) { if (block.id !== draft.from) ends({ to: draft.to.includes(block.id) ? draft.to.filter((b) => b !== block.id) : [...draft.to, block.id] }); return; }
    if (block.id === draft.from) { ends({ from: undefined, to: [] }); return; }
    ends({ to: [block.id] });
  };
  const branch = (tileId: string) => {
    const next = search && draft ? otherBranch(search.ways, Math.min(draft.pick, search.ways.length - 1), tileId) : undefined;
    if (next === undefined) setNote(`Über den anderen Zweig von „${tileName(tile(tileId))}“ führt kein Weg zum Ziel.`);
    else change({ pick: next, signal: undefined });
  };

  /* ---------- Prüfung ---------- */
  const unwatched = [...new Set(result.items.flatMap((i) => guardedBlocks(layout, i.draft)))].filter((id) => { const b = blocks.find((q) => q.id === id); return b && detectors(layout, b, state) !== "some"; });
  const canSecure = result.items.length > 0 && unwatched.length === 0;
  const secure = draft?.secure ?? canSecure;
  const dumb = [...new Map(result.items.flatMap((i) => withoutAddress(layout, i.draft.steps)).map((t) => [t.id, t])).values()];
  const twins = result.items.map((i) => sameRoute(layout, i.draft, draft?.id));
  const create = result.items.filter((_, i) => !twins[i]);
  const single = result.items[0];
  const names = (() => {
    const taken = layout.routes.filter((r) => r.id !== draft?.id).map((r) => r.name);
    return create.map((i, n) => { const s = n === 0 && !draft?.many && draft?.name?.trim() ? draft.name.trim() : routeName(layout, i.draft.from, i.draft.to, taken); taken.push(s); return s; });
  })();
  const suggestion = single ? routeName(layout, single.draft.from, single.draft.to, layout.routes.filter((r) => r.id !== draft?.id).map((r) => r.name)) : "";

  /* ---------- Speichern: immer auf den neuesten Stand des Servers, nur die Fahrstraßen ändern sich ---------- */
  const store = async (fn: (routes: Route[]) => Route[]) => {
    const now = await api<Layout>("GET", "/api/layout");
    return api<Layout>("PUT", "/api/layout", validateLayout({ ...now, routes: fn(now.routes) }));
  };
  const save = () => run((async () => {
    const made = create.map((i, n) => {
      const id = n === 0 && draft!.id ? draft!.id : newId();
      const old = layout.routes.find((r) => r.id === id);
      return { ...buildRoute(id, names[n]!, i.draft, secure), ...(old?.flank && secure ? { flank: old.flank.filter((f) => !i.draft.steps.some((s) => s.tileId === f.tileId)) } : {}) };
    });
    await store((routes) => [...routes.map((r) => made.find((m) => m.id === r.id) ?? r), ...made.filter((m) => !routes.some((r) => r.id === m.id))]);
    if (!alive.current) return;
    setTouched(false); setDraft(undefined); setTested(false); setShown(made[0]?.id);
    setSaved(made.length === 1 ? `„${made[0]!.name}“ ist gespeichert.` : `${made.length} Fahrstraßen sind gespeichert.`);
  })());
  const remove = async (r: Route) => {
    if (!await sure(`Fahrstraße „${r.name}“ löschen? Fahrplan und Regeln, die sie benutzen, finden sie dann nicht mehr.`)) return;
    await run(store((routes) => routes.filter((x) => x.id !== r.id)).then(() => { if (alive.current) { setTouched(false); setDraft(undefined); setShown(undefined); setSaved(`„${r.name}“ ist gelöscht.`); } }));
  };
  const test = async () => {
    if (!single || !await sure("Die Weichen dieses Wegs jetzt auf der Anlage stellen? Achte darauf, dass kein Zug auf ihnen steht.")) return;
    await run((async () => {
      for (const s of single.draft.steps) for (const c of tileCommands(tile(s.tileId)!, s.state)) {
        if (!alive.current || c.type !== "turnout") return;
        await api("POST", `/api/turnout/${c.address}`, { output: c.output });
        await new Promise((r) => setTimeout(r, 250));
      }
      if (alive.current) setTested(true);
    })());
  };

  /* ---------- Darstellung ---------- */
  const seen = !draft ? layout.routes.find((r) => r.id === shown) : undefined;
  const view = seen ? { ...endsOf(seen), steps: seen.steps, way: matching(layout, seen) } : single ? { from: single.draft.from, to: single.draft.to, blocks: single.draft.blocks, steps: single.draft.steps, way: single.way } : undefined;
  const from = view?.from ?? draft?.from;
  const targets = draft?.many ? draft.to : view?.to ? [view.to] : draft?.to ?? [];
  const waysShown = draft?.many ? result.items.flatMap((i) => (i.way && i.draft.from === draft.from ? [i.way] : [])) : view?.way ? [view.way] : [];
  const overlay = <WayOverlay layout={layout} from={from} to={targets} between={view?.way ? [] : view?.blocks ?? []} ways={waysShown} steps={draft?.many ? [] : (view?.steps ?? []).filter((s) => { const t = tile(s.tileId); return t && isTurnout(t); })} ends={search && !way ? search.ends : []} />;
  const steps = new Map((draft?.many ? result.items.flatMap((i) => i.draft.steps) : view?.steps ?? []).map((s) => [s.tileId, s.state]));

  const ask = !draft ? "Fahrstraße in der Liste wählen oder im Gleisbild einen Startblock antippen."
    : !draft.from ? "Startblock antippen: Wo steht der Zug?"
    : draft.manual ? "Von Hand: Weichen antippen, bis die gewünschte Lage gezeigt wird."
    : draft.many ? (draft.to.length ? `${draft.to.length} ${draft.to.length === 1 ? "Ziel" : "Ziele"} gewählt. Weitere Blöcke antippen oder abwählen.` : "Alle Zielblöcke antippen.")
    : !draft.to.length ? "Zielblock antippen: Wohin soll er fahren?"
    : way ? `Weg gefunden${search!.ways.length > 1 ? ` (${search!.ways.length} Möglichkeiten)` : ""}. Eine Weiche antippen wechselt den Zweig, ein Block das Ziel.`
    : `Kein Weg von „${blockName(draft.from)}“ nach „${blockName(target)}“.`;

  if (blocks.length < 2) return (
    <div className="empty-state">
      <p>Fahrstraßen führen von Block zu Block. Lege zuerst unter „Gleisbild bearbeiten“ das Gleisbild und mindestens zwei Blöcke an.</p>
      <button type="button" className="active" onClick={toLayout}>Gleisbild bearbeiten</button>
    </div>
  );
  const blockSelect = (label: string, value: string | undefined, set: (id?: string) => void) => (
    <label>{label}
      <select aria-label={label} value={value ?? ""} onChange={(e) => set(e.target.value || undefined)}>
        <option value="">– antippen oder wählen –</option>
        {blocks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </label>
  );
  return (
    <section className="route-editor">
      <div className="route-plan">
        <p className="route-ask" role="status"><strong>{ask}</strong>{note && <span className="hint warn"> {note}</span>}</p>
        <Diagram layout={layout} live={state} routeSteps={steps} onCell={tap} overlay={overlay} whole />
      </div>

      {!draft ? (
        <div className="panel route-side">
          <div className="head"><h2>Fahrstraßen</h2><button type="button" className="active" onClick={() => void start()}>Neue Fahrstraße</button></div>
          {saved && <p className="hint ok" role="status">{saved}</p>}
          <div className="route-scroll">
            {layout.routes.length === 0 && <p className="hint">Noch keine Fahrstraße. Tippe im Gleisbild den Block an, in dem der Zug steht, danach das Ziel. Den Weg und die Weichen sucht das Programm.</p>}
            {groupByStart(layout).map(([title, routes]) => (
              <div key={title} className="route-group">
                <h3>{title}</h3>
                <ul>
                  {routes.map((r) => (
                    <li key={r.id}>
                      <button type="button" className={shown === r.id ? "active" : ""} aria-pressed={shown === r.id} onClick={() => { setShown(shown === r.id ? undefined : r.id); setSaved(undefined); }}>
                        <strong>{r.name}</strong><small>{r.from || r.to ? "gesichert" : "nur Weichen stellen"}</small>
                      </button>
                      {shown === r.id && <span className="row tight"><button type="button" onClick={() => void edit(r)}>Bearbeiten</button><button type="button" className="danger" onClick={() => void remove(r)}>Löschen</button></span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="panel route-side">
          <div className="head"><h2>{draft.id ? "Fahrstraße bearbeiten" : draft.many ? "Mehrere Fahrstraßen" : "Neue Fahrstraße"}</h2></div>
          <div className="route-scroll">
            <div className="form route-ends">
              {blockSelect("Start", draft.from, (id) => ends({ from: id, to: draft.to.filter((b) => b !== id || !draft.many) }))}
              {!draft.many && blockSelect("Ziel", target, (id) => ends({ to: id ? [id] : [] }))}
            </div>
            {draft.many && <p>Ziele: {draft.to.length ? draft.to.map(blockName).join(", ") : "noch keines"}</p>}
            <div className="row tight">
              {!draft.many && draft.from && target && <button type="button" onClick={() => (draft.manual ? change({ from: target, to: [draft.from!], blocks: [...draft.blocks].reverse(), signal: "" }) : ends({ from: target, to: [draft.from!] }))}>Start und Ziel tauschen</button>}
              {!draft.id && !draft.manual && <label className="check"><input type="checkbox" checked={draft.many} onChange={(e) => ends({ many: e.target.checked, to: e.target.checked ? draft.to : draft.to.slice(0, 1), name: undefined })} /> Mehrere Ziele auf einmal</label>}
            </div>

            {search && !way && (
              <div className="route-problem" role="alert">
                <strong>Kein Weg gefunden</strong>
                <p>{search.turn ? `Der Zug müsste unterwegs die Richtung wechseln. Lege dafür zwei Fahrstraßen mit einem Halt dazwischen an.${search.ends.length ? " Soll es ohne Umkehren gehen, prüfe die rot markierte Stelle: Dort endet das Gleis." : ""}`
                  : search.ends.length ? "Das Gleis ist an den rot markierten Stellen nicht verbunden. Schließe die Lücke im Gleisbild, oder lege die Weichen von Hand fest." : "Die beiden Blöcke sind im Gleisbild nicht verbunden."}</p>
                <div className="row tight"><button type="button" onClick={() => void leave(toLayout)}>Gleisbild bearbeiten</button><button type="button" onClick={() => change({ manual: true, steps: [], blocks: [] })}>Von Hand festlegen</button></div>
              </div>
            )}
            {result.failed.length > 0 && draft.many && <p className="hint warn">Kein Weg nach {result.failed.map(blockName).join(", ")}. Diese Ziele werden ausgelassen.</p>}

            {single && !draft.many && (
              <>
                <label className="route-name">Name <input value={draft.name ?? ""} placeholder={suggestion} maxLength={40} onChange={(e) => change({ name: e.target.value })} /></label>
                {search && search.ways.length > 1 && way && (
                  <div className="row tight" role="group" aria-label="Weg wählen">
                    <button type="button" onClick={() => change({ pick: (search.ways.indexOf(way) + search.ways.length - 1) % search.ways.length, signal: undefined })} aria-label="Voriger Weg">‹</button>
                    <span>Weg {search.ways.indexOf(way) + 1} von {search.ways.length}</span>
                    <button type="button" onClick={() => change({ pick: (search.ways.indexOf(way) + 1) % search.ways.length, signal: undefined })} aria-label="Nächster Weg">›</button>
                  </div>
                )}
                {single.draft.blocks.length > 0 && <p className="hint">über {single.draft.blocks.map(blockName).join(", ")}</p>}
                <h3>Weichen</h3>
                {single.draft.steps.length === 0 && <p className="hint">{draft.manual ? "Noch keine. Tippe die Weichen im Gleisbild an." : "Auf diesem Weg liegt keine Weiche."}</p>}
                <ol className="route-steps">
                  {single.draft.steps.map((s) => {
                    const t = tile(s.tileId)!, off = draft.extra.some((x) => x.tileId === s.tileId), is = tested ? tileState(t, state) : undefined;
                    return (
                      <li key={s.tileId}>
                        <span>{tileName(t)}{off && <small> (Schutzweiche)</small>}</span>
                        <span>{stateName(t, s.state)}</span>
                        {tested && <small className={is === s.state ? "ok" : "warn"}>{is === s.state ? "steht richtig" : is === undefined ? "keine Meldung" : "steht anders"}</small>}
                        {off ? <button type="button" onClick={() => change({ extra: draft.extra.filter((x) => x.tileId !== s.tileId) })}>Entfernen</button>
                          : !draft.manual && search && way && otherBranch(search.ways, search.ways.indexOf(way), s.tileId) !== undefined && <button type="button" onClick={() => branch(s.tileId)}>Anderer Zweig</button>}
                      </li>
                    );
                  })}
                </ol>
                {single.draft.steps.length > 0 && state.connected && <button type="button" onClick={() => void test()}>Auf der Anlage testen</button>}
              </>
            )}
            {draft.many && create.length > 0 && <><h3>Wird angelegt</h3><ul className="route-made">{create.map((i, n) => <li key={`${i.draft.from}-${i.draft.to}`}>{names[n]} <small>{i.draft.steps.length} {i.draft.steps.length === 1 ? "Weiche" : "Weichen"}</small></li>)}</ul></>}

            {result.items.length > 0 && (
              <>
                {!draft.id && <label className="check"><input type="checkbox" checked={draft.both} onChange={(e) => change({ both: e.target.checked })} /> Auch die Gegenrichtung anlegen</label>}
                <label className="check"><input type="checkbox" checked={secure} disabled={!canSecure && !secure} onChange={(e) => change({ secure: e.target.checked })} /> Fahrstraße sichern</label>
                <p className={`hint${secure && !canSecure ? " warn" : ""}`}>
                  {canSecure ? (secure ? "Vor dem Stellen wird geprüft, ob alle Blöcke frei sind. Danach sind die Weichen verriegelt, bis der Zug am Ziel ist." : "Es werden nur die Weichen gestellt, ohne Prüfung und Verriegelung.")
                    : <>Ohne Melder: {unwatched.map(blockName).join(", ")}. {secure ? "Diese gesicherte Fahrstraße wird deshalb immer abgelehnt." : "Deshalb werden nur die Weichen gestellt, ohne Prüfung und Verriegelung. Sobald alle Blöcke Melder haben, kannst du die Sicherung hier einschalten."}</>}
                </p>
                {dumb.length > 0 && <p className="hint warn">Ohne Adresse und deshalb nicht stellbar: {dumb.map(tileName).join(", ")}.</p>}
                {twins.some(Boolean) && <p className="hint warn">Gibt es schon: {twins.flatMap((t) => (t ? [`„${t.name}“`] : [])).join(", ")}.{create.length > 0 ? " Wird nicht doppelt angelegt." : ""}</p>}
              </>
            )}

            {!draft.many && draft.from && (
              <details className="route-more" open={draft.manual || undefined}>
                <summary>Einzelheiten</summary>
                {secure && single && (
                  <label>Startsignal
                    <select value={single.draft.signals[0] ?? ""} onChange={(e) => change({ signal: e.target.value })}>
                      <option value="">keines</option>
                      {layout.tiles.filter((t) => t.kind === "signal").map((t) => <option key={t.id} value={t.id}>{t.label ?? `Signal ${t.address ?? t.id}`}</option>)}
                    </select>
                  </label>
                )}
                <label className="check"><input type="checkbox" checked={draft.manual} onChange={(e) => change(e.target.checked ? { manual: true, steps: single?.draft.steps ?? [], blocks: single?.draft.blocks ?? [], signal: single?.draft.signals[0] ?? "", extra: [] } : { manual: false, pick: 0, signal: undefined })} /> Weichen und Blöcke von Hand festlegen</label>
                {draft.manual && (
                  <fieldset className="between">
                    <legend>Blöcke dazwischen (in Fahrtrichtung anklicken)</legend>
                    {blocks.filter((b) => b.id !== draft.from && b.id !== target).map((b) => {
                      const pos = draft.blocks.indexOf(b.id);
                      return <label key={b.id} className="check"><input type="checkbox" checked={pos >= 0} onChange={(e) => change({ blocks: e.target.checked ? [...draft.blocks, b.id] : draft.blocks.filter((x) => x !== b.id) })} /> {pos >= 0 ? `${pos + 1}. ` : ""}{b.name}</label>;
                    })}
                  </fieldset>
                )}
              </details>
            )}
          </div>
          <div className="row route-actions">
            <button type="button" className="active" disabled={!create.length || (!!draft.id && !touched) || !!state.demo} title={state.demo ? "In der Demo wird nichts gespeichert" : undefined} onClick={() => void save()}>{create.length > 1 ? `${create.length} Fahrstraßen speichern` : "Speichern"}</button>
            <button type="button" onClick={() => void leave(() => setDraft(undefined))}>{touched ? "Abbrechen" : "Zurück"}</button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Der gefundene Weg einer gespeicherten Fahrstraße, für die Anzeige; undefined, wenn sie von Hand anders festgelegt ist. */
function matching(layout: Layout, r: Route): Way | undefined {
  const d = openRoute(layout, r);
  return d.manual || !d.from || !d.to[0] ? undefined : findWays(layout, d.from, d.to[0]).ways[d.pick];
}

function groupByStart(layout: Layout): [string, Route[]][] {
  const groups = new Map<string, Route[]>();
  for (const r of layout.routes) {
    const b = layout.blocks?.find((q) => q.id === endsOf(r).from);
    const title = b ? `Von ${b.name}` : "Ohne Start und Ziel";
    groups.set(title, [...(groups.get(title) ?? []), r]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b, "de", { numeric: true }));
}

const at = (t: Tile, d: number) => (d === CENTER ? [t.x * S + S / 2, t.y * S + S / 2] : [t.x * S + S / 2 + (VEC[d]![0] * S) / 2, t.y * S + S / 2 + (VEC[d]![1] * S) / 2]);
const line = (t: Tile, path: number) => { const [a, b] = tilePaths(t)[path]!; return `M${at(t, a).join(" ")} L${at(t, CENTER).join(" ")} L${at(t, b).join(" ")}`; };

/** Gleisfeld in der Mitte eines Blocks, möglichst keine Weiche */
function middle(tiles: Tile[]): Tile | undefined {
  const plain = tiles.filter((t) => hasTrack(t) && !isTurnout(t));
  return plain[Math.floor(plain.length / 2)] ?? tiles.find(hasTrack);
}

/** Start, Ziel und Weg über dem Gleisbild; S und Z stehen dran, damit es nicht allein an der Farbe hängt. */
function WayOverlay({ layout, from, to, between, ways, steps, ends }: { layout: Layout; from?: string; to: string[]; between: string[]; ways: Way[]; steps: RouteStep[]; ends: string[] }) {
  const of = (id?: string) => { const ids = new Set(layout.blocks?.find((b) => b.id === id)?.tileIds); return layout.tiles.filter((t) => ids.has(t.id)); };
  const onWay = new Set(ways.flatMap((w) => w.passes.map((p) => p.tile.id)));
  const area = (id: string | undefined, cls: string) => of(id).filter((t) => !onWay.has(t.id) || !isTurnout(t)).flatMap((t) => tilePaths(t).map((_, i) => <path key={`${cls}${t.id}${i}`} className={cls} d={line(t, i)} />));
  const badge = (id: string | undefined, cls: string, text: string) => {
    const t = middle(of(id));
    return t && <g key={`${cls}-${id}`} className={`way-badge ${cls}`}><circle cx={t.x * S + S / 2} cy={t.y * S + S / 2} r={15} /><text x={t.x * S + S / 2} y={t.y * S + S / 2 + 6}>{text}</text></g>;
  };
  const seen = new Set<string>();
  return (
    <g className="way-overlay" aria-hidden="true">
      {between.map((b) => area(b, "way-line"))}
      {area(from, "way-from")}
      {to.map((b) => area(b, "way-to"))}
      {ways.map((w) => w.passes.filter((p) => { const k = `${p.tile.id}/${p.path}`; return !seen.has(k) && !!seen.add(k); }).map((p) => <path key={`${wayKey(w)}${p.tile.id}${p.path}`} className="way-line" d={line(p.tile, p.path)} />))}
      {(layout.blocks ?? []).map((b) => { const t = middle(of(b.id)); return t && <text key={b.id} className="way-name" x={t.x * S + S / 2} y={t.y * S + S / 2 - 12}>{b.name}</text>; })}
      {badge(from, "way-from", "S")}
      {to.filter((b) => b !== from).map((b) => badge(b, "way-to", "Z"))}
      {steps.map((s, i) => { const t = layout.tiles.find((x) => x.id === s.tileId)!; return <g key={s.tileId} className="way-badge way-turnout"><circle cx={t.x * S + S / 2} cy={t.y * S + S / 2} r={13} /><text x={t.x * S + S / 2} y={t.y * S + S / 2 + 5}>{i + 1}</text></g>; })}
      {ends.map((id) => { const t = layout.tiles.find((x) => x.id === id)!; return <g key={id} className="way-badge way-end"><circle cx={t.x * S + S / 2} cy={t.y * S + S / 2} r={15} /><text x={t.x * S + S / 2} y={t.y * S + S / 2 + 6}>!</text></g>; })}
    </g>
  );
}
