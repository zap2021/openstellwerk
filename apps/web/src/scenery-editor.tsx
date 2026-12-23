import { useEffect, useReducer, useRef, useState } from "react";
import { validateScenery, type ObjectKind, type Point, type Scenery } from "@openstellwerk/scenery";
import { api, type StationState } from "./api";
import { sure } from "./confirm";
import { placeName, useNewest } from "./light-data";
import type { PlanScene } from "./light3d/view";
import { keptDraft, onNewer, packDraft, refusal, restoreDraft, type Drawing as Sketched } from "./scenery-draft";
import {
  addObject, addPost, addTerrain, addTrack, copyObject, firstProblem, History, landing, moveObject, patchObject, preview, pushOver, removeObject, removePath, rotateObject, terrainAt, trackAt, type Confirmed, type GroundAt, type Size,
} from "./scenery-edit";
import { BoardPanel, NewPanel, ObjectPanel, TerrainPanel, TrackPanel, useDevices, type Change, type SideTab } from "./scenery-panels";
import { groundUnder, Stage } from "./scenery-stage";
import { useUnsaved } from "./unsaved";

type Run = (p: Promise<unknown>) => Promise<void>;
type Drawing = Sketched["tool"];
type Tool = "select" | "post" | ObjectKind | Drawing;

const ICONS: Record<Exclude<Tool, "post">, string> = {
  select: "m6 3 12 9-6 1-3 6Z", house: "M4 11 12 4l8 7M6 10v10h12V10M10 20v-5h4v5", church: "M7 3v4M5 5h4M4 20V11l3-4 3 4v9M10 13l5-3 5 3v7H4", hall: "M3 11l9-5 9 5v9H3ZM8 20v-5h8v5",
  lampGroup: "M12 9v12M9 21h6M9 6a3 3 0 1 1 6 0c0 2-1 3-3 3s-3-1-3-3Z", tree: "m12 3 6 9h-3l4 5H5l4-5H6ZM12 17v4", platform: "M4 9l8-4 8 4M12 5v11M3 16h18v4H3Z", street: "M8 4 4 20M16 4l4 16M12 5v3m0 3v3m0 3v3",
  terrain: "M3 19c4 0 4-6 8-6s3-6 10-7v13Z", track: "M8 3v18M16 3v18M5 7h14M5 12h14M5 17h14",
};
const PALETTE: [Exclude<Tool, "post">, string][] = [
  ["select", "Auswählen"], ["house", "Haus"], ["church", "Kirche"], ["hall", "Halle"], ["lampGroup", "Laternen"], ["tree", "Bäume"], ["platform", "Bahnsteig"], ["street", "Straße"], ["terrain", "Gelände"], ["track", "Gleis"],
];
const DOUBLE_TAP_MS = 350, KEEP_MS = 400, REACH_PX = 14;
const isDrawing = (t: Tool): t is Drawing => t === "terrain" || t === "track";

/** Plan bearbeiten: lädt den gespeicherten Plan, danach arbeitet der Editor mit seinem Entwurf. */
export default function SceneryEditorPage({ state, user, run, fresh, toLight }: { state: StationState; /** Kennung des Kontos, leer ohne Konten */ user: string; run: Run; fresh: boolean; toLight: () => void }) {
  const { value: latest, error } = useNewest<Scenery>("/api/scenery", state.sceneryRev);
  return (
    <section className="scenery-page">
      <div className="scenery-narrow">
        <p className="hint">Zum Bearbeiten braucht der Plan mehr Platz: Drehe das Tablet quer oder nimm einen Rechner. Schalten kannst du das Licht auch hier.</p>
        <button type="button" className="active" onClick={toLight}>Zum Licht</button>
      </div>
      {latest ? <Editor latest={latest} user={user} run={run} fresh={fresh} toLight={toLight} />
        : <p className={`hint${error ? " warn" : ""}`} role="status">{error ? `Der Plan konnte nicht geladen werden: ${error} Es wird weiter versucht.` : "Plan wird geladen …"}</p>}
    </section>
  );
}

function Editor({ latest, user, run, fresh, toLight }: { latest: Scenery; user: string; run: Run; fresh: boolean; toLight: () => void }) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const history = useRef<History<Scenery>>();
  /** Entwurf, den eine beendete Anmeldung unterbrochen hat. */
  const [restored] = useState(() => restoreDraft(keptDraft.read(user), user, latest));
  if (!history.current) {
    history.current = new History(latest);
    if (restored?.rev === latest.rev && restored.plan !== latest) history.current.push(restored.plan);
    else if (restored) history.current = new History(restored.plan); // zum neueren Stand führt nur „Neuen Stand laden“
  }
  const draft = history.current.value;
  /** Gespeicherter Stand, auf dem der Entwurf beruht. */
  const [base, setBase] = useState({ rev: restored?.rev ?? latest.rev, plan: latest });
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState(restored && "Dein ungespeicherter Entwurf ist wieder da.");
  const dirty = draft !== base.plan;

  const [tool, setTool] = useState<Tool>(restored?.drawing?.tool ?? "select");
  const [selected, setSelected] = useState<string>();
  const [drawn, setDrawn] = useState<Point[]>(restored?.drawing?.points ?? []);
  const [level, setLevel] = useState(() => restored?.drawing?.levelId ?? mainLevel(latest));
  const [mode, setMode] = useState<"3d" | "top">(restored?.drawing ? "top" : "3d");
  const [openRoom, setOpenRoom] = useState<string>();
  const [tab, setTab] = useState<SideTab>("rooms");
  /** Gewählte Maße je Art für das nächste neue Objekt. */
  const [sizes, setSizes] = useState<Partial<Record<ObjectKind, Size>>>({});
  const [badLeds, setBadLeds] = useState<Record<string, string>>({});
  /** Nicht im Plan und nicht im aufgehobenen Entwurf: Nach einer neuen Anmeldung wird noch einmal gefragt. */
  const [confirmed, setConfirmed] = useState<Confirmed>(new Set());
  const devices = useDevices(selected);
  const levelId = draft.levels.some((l) => l.id === level) ? level : mainLevel(draft);
  const object = draft.objects.find((o) => o.id === selected), terrain = draft.terrain.find((t) => t.id === selected), track = draft.tracks.find((t) => t.id === selected);

  /* ---- Entwurf aufheben ---- */
  const drawing = drawn.length > 0;
  const waiting = useRef<() => void>(), kept = useRef(!!restored);
  const keepNow = () => { const write = waiting.current; waiting.current = undefined; write?.(); };
  const forget = () => { waiting.current = undefined; if (kept.current) keptDraft.drop(user); kept.current = false; };
  useUnsaved(dirty || drawing, forget);
  useEffect(() => {
    if (!dirty && !drawing) { forget(); return; }
    waiting.current = () => { kept.current = true; keptDraft.write(user, packDraft(user, base.rev, draft, isDrawing(tool) && drawing ? { tool, levelId, points: drawn } : undefined)); };
    const h = setTimeout(keepNow, KEEP_MS); // Tippen und Farbwähler ändern schnell hintereinander
    return () => clearTimeout(h);
  }, [draft, base, drawn, tool, levelId, user]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => keepNow, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- Ändern ---- */
  const lastKey = useRef<string>();
  /** Mit gleichem `key` hintereinander (Tippen in einem Feld) bleibt es ein Schritt. */
  const change: Change = (f, key) => {
    try {
      const made = pushOver(history.current!, f, key !== undefined && key === lastKey.current);
      lastKey.current = made ? key : undefined;
      setNotice(undefined);
    } catch (e) { lastKey.current = undefined; setNotice((e as Error).message); }
    redraw();
  };
  const step = (what: "undo" | "redo") => { history.current![what](); lastKey.current = undefined; setNotice(undefined); setBadLeds({}); redraw(); };
  const pick = (id?: string) => { setSelected(id); setOpenRoom(undefined); lastKey.current = undefined; };
  /** Anlegen: Das Neue ist danach gewählt. */
  const create = (f: (s: Scenery) => { scenery: Scenery; id: string }) => {
    let id: string | undefined;
    change((s) => { const made = f(s); id = made.id; return made.scenery; });
    if (id) pick(id);
    return id;
  };
  const adopt = (s: Scenery) => { history.current = new History(s); lastKey.current = undefined; setBase({ rev: s.rev, plan: s }); setConflict(false); setNotice(undefined); setDrawn([]); setBadLeds({}); setConfirmed(new Set()); redraw(); };

  /** „Neuen Stand laden“: Wer inzwischen weitergearbeitet hat, behält seine Arbeit. */
  const now = useRef<unknown[]>([]);
  now.current = [history.current.value, drawn];
  const reload = async () => {
    const before = now.current;
    const s = await api<Scenery>("GET", "/api/scenery");
    if (now.current.some((v, i) => v !== before[i])) { setNotice("Du hast inzwischen weitergearbeitet, der neue Stand wurde deshalb nicht geladen."); return; }
    adopt(s);
    pick(undefined);
  };

  /* ---- Speichern ---- */
  const save = () => {
    const sent = history.current!.value, problem = firstProblem(sent, devices.list ?? [], badLeds, { saved: base.plan, confirmed });
    if (problem) {
      const at = sent.objects.find((o) => o.id === problem.objectId);
      pick(problem.objectId);
      setOpenRoom(problem.lightId);
      if (problem.lightId) setTab("rooms");
      if (!isDrawing(tool)) { setTool("select"); if (at) setLevel(at.levelId); } // die Zeichnung gehört zu ihrer Ebene
      setNotice(`Nicht gespeichert: ${problem.message}`);
      return;
    }
    void run((async () => {
      setSaving(true);
      setNotice(undefined);
      lastKey.current = undefined;
      try {
        const saved = await api<Scenery>("PUT", "/api/scenery", validateScenery({ ...sent, rev: base.rev }));
        setBase({ rev: saved.rev, plan: sent });
        setConflict(false);
      } catch (e) {
        const { status } = e as { status?: number };
        if (refusal(status, status === 409 ? (await api<Scenery>("GET", "/api/scenery")).rev : undefined, base.rev) === "error") throw e;
        setConflict(true);
      } finally { setSaving(false); }
    })());
  };
  useEffect(() => {
    const what = onNewer({ latest, baseRev: base.rev, draft, dirty, drawing, saving });
    if (what === "adopt") adopt(latest);
    else if (what === "own") setBase({ rev: latest.rev, plan: draft });
    else if (what === "conflict") setConflict(true);
  }, [latest, saving, drawing]); // eslint-disable-line react-hooks/exhaustive-deps
  const empty = !draft.objects.length && !draft.terrain.length && !draft.tracks.length;

  /* ---- Zeichnen ---- */
  const start = (t: Tool) => {
    setDrawn([]);
    setNotice(undefined);
    setTool(t);
    if (t !== "select" && t !== "post") pick(undefined);
    if (isDrawing(t)) setMode("top");
  };
  const enough = drawn.length >= (tool === "terrain" ? 3 : 2);
  const finish = (closed = false) => {
    if (!enough) return;
    create((s) => (tool === "terrain" ? addTerrain(s, levelId, drawn) : addTrack(s, levelId, drawn, closed)));
    setTool("select");
    setDrawn([]);
  };
  const lastTap = useRef({ at: 0, x: 0, y: 0 });
  const draw = (e: { clientX: number; clientY: number }, groundAt: GroundAt, reach: number) => {
    const g = groundAt(0), before = lastTap.current, now = performance.now();
    lastTap.current = { at: now, x: e.clientX, y: e.clientY };
    if (!g) return;
    if (now - before.at < DOUBLE_TAP_MS && Math.hypot(e.clientX - before.x, e.clientY - before.y) < 2 * REACH_PX) { finish(); return; }
    // Knapp daneben getippt heißt: genau auf den Rand
    const p: Point = [Math.min(draft.board.w, Math.max(0, Math.round(g[0]))), Math.min(draft.board.d, Math.max(0, Math.round(g[1])))];
    const [first] = drawn;
    if (first && drawn.length > 2 && Math.hypot(first[0] - p[0], first[1] - p[1]) < reach) { finish(true); return; }
    if (drawn.length >= 200) { setNotice("Höchstens 200 Punkte je Stück. Bitte „Fertig“ antippen."); return; }
    if (drawn.at(-1)?.join() !== p.join()) setDrawn([...drawn, p]);
  };

  const tap = (scene: PlanScene, hit: string | undefined, e: { clientX: number; clientY: number }) => {
    const groundAt = groundUnder(scene, e, levelId), side = scene.groundAt(e.clientX + REACH_PX, e.clientY, levelId), here = groundAt(0);
    const reach = side && here ? Math.max(2.5, Math.hypot(side[0] - here[0], side[1] - here[1])) : 2.5;
    if (isDrawing(tool)) { draw(e, groundAt, reach); return; }
    if (tool === "select") {
      pick(hit ?? terrainAt(draft, levelId, groundAt) ?? (here && trackAt(draft, levelId, here, reach)));
      return;
    }
    const at = landing(draft, levelId, groundAt);
    if (!at || at[0] < 0 || at[1] < 0 || at[0] > draft.board.w || at[1] > draft.board.d) { setNotice("Das liegt neben der Grundfläche."); return; }
    if (tool === "post") { if (object) change((s) => addPost(s, object.id, at)); return; }
    if (create((s) => addObject(s, tool, at, levelId, sizes[tool])) && tool !== "tree") setTool("select"); // Bäume setzt man in Reihe
  };

  /* ---- Aktionen am Gewählten, auch per Taste ---- */
  const remove = async () => {
    if (!selected) return;
    if (object) {
      const wired = draft.lights.filter((l) => l.objectId === object.id && l.output).length;
      if (wired && !await sure(`„${placeName(object)}“ löschen? ${wired === 1 ? "Ein Raum ist angeschlossen, sein Anschluss geht" : `${wired} Räume sind angeschlossen, ihre Anschlüsse gehen`} mit verloren.`)) return;
      change((s) => removeObject(s, object.id));
    } else change((s) => removePath(s, selected));
    pick(undefined);
    setTool("select");
  };
  const duplicate = () => object && create((s) => copyObject(s, object.id));
  const placing = tool === "select" || tool === "post" || isDrawing(tool) ? undefined : tool;
  const ghost = placing && ((groundAt: GroundAt) => {
    const at = landing(draft, levelId, groundAt);
    if (!at || at[0] < 0 || at[1] < 0 || at[0] > draft.board.w || at[1] > draft.board.d) return undefined;
    return { levelId, closed: true, ...preview(draft, placing, at, levelId, sizes[placing]) };
  });
  const cancel = () => { if (tool !== "select") start("select"); else pick(undefined); };

  const dragging = useRef(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (!fresh || dragging.current || document.querySelector("dialog[open]") || target.closest("input, select, textarea")) return;
      const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      const move = ({ arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] } as Record<string, Point>)[k];
      if (ctrl && k === "z") {
        if (e.shiftKey) step("redo"); else if (drawn.length) setDrawn(drawn.slice(0, -1)); else step("undo");
      } else if (ctrl || e.altKey) return;
      else if (move && object) {
        const next = moveObject(draft, object.id, [object.x + move[0], object.y + move[1]]);
        change(() => next, `move ${object.id}`); // gehalten ist es ein Schritt
      } else if (k === "r" && object) change((s) => rotateObject(s, object.id, e.shiftKey ? -15 : 15));
      else if (k === "delete" || k === "backspace") { if (isDrawing(tool)) setDrawn(drawn.slice(0, -1)); else void remove(); }
      else if (k === "escape") cancel();
      else if (k === "enter" && isDrawing(tool) && !target.closest("button")) finish();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const shown = isDrawing(tool) ? { levelId, points: drawn, closed: tool === "terrain", height: 0 }
    : terrain ? { levelId: terrain.levelId, points: terrain.points, closed: true, height: Math.max(terrain.z, terrain.z + terrain.height) }
    : track && { levelId: track.levelId, points: track.points, closed: track.closed, height: 0 };
  const hint = isDrawing(tool)
    ? `${tool === "terrain" ? "Umriss des Geländes" : "Verlauf des Gleises"} Punkt für Punkt antippen, ${tool === "terrain" ? "Rundungen mit dichten Punkten" : "Bögen werden gerundet, erster Punkt noch einmal schließt den Kreis"}. Doppeltipp beendet.`
    : tool === "post" ? "Antippen, wo weitere Leuchten dieser Gruppe stehen sollen."
    : tool === "tree" ? "Antippen, wo Bäume stehen sollen, einen nach dem anderen."
    : tool !== "select" ? "Antippen, wo es stehen soll."
    : terrain || track ? "Gelände und Gleise lassen sich nicht ziehen, nur löschen und neu zeichnen."
    : object ? "Gewähltes mit dem Finger ziehen. Daneben ziehen bewegt die Ansicht." : "Antippen wählt aus, danach lässt es sich ziehen.";

  return (
    <div className="scenery-editor">
      <div className="scenery-head">
        <h2>Plan bearbeiten{dirty ? " *" : ""}</h2>
        <div className="plan-keys">
          <button type="button" disabled={!history.current.canUndo} onClick={() => step("undo")} title="Strg+Z">Rückgängig</button>
          <button type="button" disabled={!history.current.canRedo} onClick={() => step("redo")} title="Strg+Umschalt+Z">Wiederholen</button>
        </div>
        <button type="button" onClick={toLight}>Zum Licht</button>
        <button type="button" className="cta" disabled={!dirty || saving} onClick={save}>{saving ? "Speichert …" : "Speichern"}</button>
      </div>
      {conflict && (
        <div className="error scenery-conflict" role="alert">
          <span>Der Plan wurde inzwischen auf einem anderen Gerät geändert. Dein Entwurf ist noch da, lässt sich aber nicht mehr speichern. Mit dem neuen Stand geht er verloren.</span>
          <button type="button" onClick={() => run(reload())}>Neuen Stand laden</button>
          <button type="button" onClick={() => setConflict(false)}>Weiter bearbeiten</button>
        </div>
      )}
      <div className="scenery-work">
        <div className="scenery-palette" role="group" aria-label="Werkzeug">
          {PALETTE.map(([id, label]) => (
            <button key={id} type="button" className={tool === id ? "active" : ""} aria-pressed={tool === id} onClick={() => start(tool === id ? "select" : id)}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[id]} /></svg>{label}
            </button>
          ))}
        </div>
        <div className="scenery-plan">
          <div className="plan-tools">
            <div className="plan-keys" role="group" aria-label="Ansicht">
              {([["3d", "3D"], ["top", "Von oben"]] as const).map(([id, label]) => (
                <button key={id} type="button" className={mode === id ? "active" : ""} aria-pressed={mode === id} disabled={id === "3d" && isDrawing(tool)} onClick={() => setMode(id)}>{label}</button>
              ))}
            </div>
            {draft.levels.length > 1 && (
              <div className="plan-keys" role="group" aria-label="Ebene bearbeiten">
                {draft.levels.map((l) => (
                  <button key={l.id} type="button" className={l.id === levelId ? "active" : ""} aria-pressed={l.id === levelId} title="Diese Ebene bearbeiten, höhere ausblenden"
                    onClick={() => { setLevel(l.id); pick(undefined); setDrawn([]); if (tool === "post") setTool("select"); }}>{l.name}</button>
                ))}
              </div>
            )}
          </div>
          <Stage draft={draft} levelId={levelId} mode={mode} object={object} sketch={shown} glow={openRoom} aim={tool !== "select"} ghost={ghost} tap={tap} dragging={dragging}
            moved={(id, to) => change((s) => moveObject(s, id, to))}>
            {empty && tool === "select" && (
              <div className="scenery-empty">
                <span>Der Plan ist noch leer. Wähle links, was du setzen willst, oder sieh dir zuerst ein Beispiel an.</span>
                <button type="button" onClick={() => run(api<Scenery>("GET", "/api/scenery/example").then((s) => { change((d) => ({ ...s, rev: d.rev })); setLevel(mainLevel(s)); }))}>Beispielplan laden</button>
              </div>
            )}
          </Stage>
          <div className="scenery-status">
            <p className={`hint${notice ? " warn" : ""}`} role="status">{notice ?? hint}</p>
            {isDrawing(tool) && drawn.length > 0 && <button type="button" onClick={() => setDrawn(drawn.slice(0, -1))}>Letzten Punkt weg</button>}
            {isDrawing(tool) && enough && <button type="button" className="active" onClick={() => finish()}>Fertig</button>}
            {tool !== "select" && !(isDrawing(tool) && enough) && <button type="button" onClick={() => start("select")}>{tool === "tree" || tool === "post" ? "Fertig" : "Abbrechen"}</button>}
          </div>
        </div>
        <div key={placing ?? selected ?? "board"} className="scenery-side" onBlur={() => { lastKey.current = undefined; }}>
          {placing ? (
            <NewPanel key={placing} kind={placing} size={sizes[placing] ?? {}} set={(size) => setSizes({ ...sizes, [placing]: size })} />
          ) : object ? (
            <ObjectPanel key={object.id} s={draft} o={object} change={change} devices={devices}
              leds={{ bad: badLeds, set: (id, text) => setBadLeds(({ [id]: _, ...rest }) => (text === undefined ? rest : { ...rest, [id]: text })) }}
              z21={{ saved: base.plan, confirmed, confirm: (key, on) => setConfirmed((all) => new Set(on ? [...all, key] : [...all].filter((k) => k !== key))) }}
              duplicate={duplicate} remove={remove} posting={tool === "post"} post={(on) => setTool(on ? "post" : "select")}
              openRoom={openRoom} setOpenRoom={setOpenRoom} toLevel={(id) => { change((s) => patchObject(s, object.id, { levelId: id })); setLevel(id); }} tab={tab} setTab={setTab} />
          ) : terrain ? (
            <TerrainPanel key={terrain.id} t={terrain} change={change} remove={remove} />
          ) : track ? (
            <TrackPanel key={track.id} t={track} change={change} remove={remove} />
          ) : <BoardPanel s={draft} levelId={levelId} change={change} pick={pick} addedLevel={setLevel} />}
        </div>
      </div>
    </div>
  );
}

const mainLevel = (s: Scenery) => s.levels.reduce((a, b) => (Math.abs(b.z) < Math.abs(a.z) ? b : a)).id;
