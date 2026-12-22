import { useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { LIGHT_KINDS, LIMITS, roomSlots, validateScenery, type Light, type ObjectKind, type Point, type Scenery, type SceneryObject } from "@openstellwerk/scenery";
import { api, type StationState } from "./api";
import { sure } from "./confirm";
import { kindName, placeName, useNewest } from "./light-data";
import { ROOFS } from "./light3d/build";
import { COLORS, WARM } from "./light3d/looks";
import { PlanScene, TAP_PX } from "./light3d/view";
import {
  addLevel, addObject, addPost, addTerrain, addTrack, copyObject, dropPost, formatLeds, History, landing, ledClash, levelEmpty, lightPlace, moveObject, newId, nextLed, parseLeds, patchLevel,
  patchObject, patchTerrain, patchTrack, pushOver, removeLevel, removeObject, removePath, rotateObject, setBoard, setRooms, terrainAt, trackAt, type GroundAt,
} from "./scenery-edit";
import { UiIcon } from "./ui-icon";
import { useUnsaved } from "./unsaved";

type Run = (p: Promise<unknown>) => Promise<void>;
type Drawing = "terrain" | "track";
type Tool = "select" | "post" | ObjectKind | Drawing;
type Change = (f: (s: Scenery) => Scenery, key?: string) => void;
interface Device { id: string; name: string; kind: string; host: string }

const ICONS: Record<Exclude<Tool, "post">, string> = {
  select: "m6 3 12 9-6 1-3 6Z", house: "M4 11 12 4l8 7M6 10v10h12V10M10 20v-5h4v5", church: "M7 3v4M5 5h4M4 20V11l3-4 3 4v9M10 13l5-3 5 3v7H4", hall: "M3 11l9-5 9 5v9H3ZM8 20v-5h8v5",
  lampGroup: "M12 9v12M9 21h6M9 6a3 3 0 1 1 6 0c0 2-1 3-3 3s-3-1-3-3Z", tree: "m12 3 6 9h-3l4 5H5l4-5H6ZM12 17v4", platform: "M4 9l8-4 8 4M12 5v11M3 16h18v4H3Z", street: "M8 4 4 20M16 4l4 16M12 5v3m0 3v3m0 3v3",
  terrain: "M3 19c4 0 4-6 8-6s3-6 10-7v13Z", track: "M8 3v18M16 3v18M5 7h14M5 12h14M5 17h14",
};
const PALETTE: [Exclude<Tool, "post">, string][] = [
  ["select", "Auswählen"], ["house", "Haus"], ["church", "Kirche"], ["hall", "Halle"], ["lampGroup", "Laternen"], ["tree", "Bäume"], ["platform", "Bahnsteig"], ["street", "Straße"], ["terrain", "Gelände"], ["track", "Gleis"],
];
const ROOF_NAMES: Record<string, string> = { ziegel: "Ziegelrot", schiefer: "Schiefergrau" };
const DOUBLE_TAP_MS = 350, REACH_PX = 14;
const floorName = (f: number) => (f === 0 ? "Erdgeschoss" : `${f}. Stock`);
const isDrawing = (t: Tool): t is Drawing => t === "terrain" || t === "track";
const sameContent = (a: Scenery, b: Scenery) => JSON.stringify({ ...a, rev: 0 }) === JSON.stringify({ ...b, rev: 0 });

/** Plan bearbeiten: lädt den gespeicherten Plan, danach arbeitet der Editor mit seinem Entwurf. */
export default function SceneryEditorPage({ state, run, fresh, toLight }: { state: StationState; run: Run; fresh: boolean; toLight: () => void }) {
  const { value: latest, error } = useNewest<Scenery>("/api/scenery", state.sceneryRev);
  return (
    <section className="scenery-page">
      <p className="hint scenery-narrow">Zum Bearbeiten bitte Tablet quer oder Rechner benutzen.</p>
      {latest ? <Editor latest={latest} run={run} fresh={fresh} toLight={toLight} />
        : <p className={`hint${error ? " warn" : ""}`} role="status">{error ? `Der Plan konnte nicht geladen werden: ${error} Es wird weiter versucht.` : "Plan wird geladen …"}</p>}
    </section>
  );
}

function Editor({ latest, run, fresh, toLight }: { latest: Scenery; run: Run; fresh: boolean; toLight: () => void }) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const history = useRef<History<Scenery>>();
  history.current ??= new History(latest);
  const draft = history.current.value;
  /** Gespeicherter Stand, auf dem der Entwurf beruht. */
  const [base, setBase] = useState({ rev: latest.rev, plan: latest });
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState<string>();
  const dirty = draft !== base.plan;
  useUnsaved(dirty);

  const [tool, setTool] = useState<Tool>("select");
  const [selected, setSelected] = useState<string>();
  const [drawn, setDrawn] = useState<Point[]>([]);
  const [level, setLevel] = useState(() => mainLevel(latest));
  const [mode, setMode] = useState<"3d" | "top">("3d");
  const [openRoom, setOpenRoom] = useState<string>();
  const levelId = draft.levels.some((l) => l.id === level) ? level : mainLevel(draft);
  const object = draft.objects.find((o) => o.id === selected), terrain = draft.terrain.find((t) => t.id === selected), track = draft.tracks.find((t) => t.id === selected);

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
  const step = (what: "undo" | "redo") => { history.current![what](); lastKey.current = undefined; setNotice(undefined); redraw(); };
  const pick = (id?: string) => { setSelected(id); setOpenRoom(undefined); lastKey.current = undefined; };
  /** Anlegen: Das Neue ist danach gewählt. */
  const create = (f: (s: Scenery) => { scenery: Scenery; id: string }) => {
    let id: string | undefined;
    change((s) => { const made = f(s); id = made.id; return made.scenery; });
    if (id) pick(id);
    return id;
  };
  const adopt = (s: Scenery) => { history.current = new History(s); lastKey.current = undefined; setBase({ rev: s.rev, plan: s }); setConflict(false); setNotice(undefined); setDrawn([]); redraw(); };

  /* ---- Speichern ---- */
  const save = () => run((async () => {
    const sent = history.current!.value;
    setSaving(true);
    lastKey.current = undefined;
    try {
      const saved = await api<Scenery>("PUT", "/api/scenery", validateScenery({ ...sent, rev: base.rev }));
      setBase({ rev: saved.rev, plan: sent });
      setConflict(false);
    } catch (e) {
      // 409 heißt auch „Adresse belegt“: Nur ein neuerer Stand ist ein Konflikt
      if ((e as { status?: number }).status !== 409 || (await api<Scenery>("GET", "/api/scenery")).rev === base.rev) throw e;
      setConflict(true);
    } finally { setSaving(false); }
  })());
  useEffect(() => {
    if (saving || latest.rev <= base.rev) return;
    if (!dirty) { adopt(latest); return; }
    // Ging nur die Antwort auf das eigene Speichern verloren, ist der neue Stand der eigene Entwurf
    try { if (sameContent(latest, validateScenery(draft))) { setBase({ rev: latest.rev, plan: draft }); return; } } catch { /* unfertiger Entwurf */ }
    setConflict(true);
  }, [latest, saving]); // eslint-disable-line react-hooks/exhaustive-deps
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
    if (create((s) => addObject(s, tool, at, levelId)) && tool !== "tree") setTool("select"); // Bäume setzt man in Reihe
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
          <button type="button" onClick={() => run(api<Scenery>("GET", "/api/scenery").then((s) => { adopt(s); pick(undefined); }))}>Neuen Stand laden</button>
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
          <Stage draft={draft} levelId={levelId} mode={mode} object={object} sketch={shown} glow={openRoom} aim={tool !== "select"} tap={tap} dragging={dragging}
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
        <div key={selected ?? "board"} className="scenery-side" onBlur={() => { lastKey.current = undefined; }}>
          {object ? (
            <ObjectPanel key={object.id} s={draft} o={object} change={change} duplicate={duplicate} remove={remove} posting={tool === "post"} post={(on) => setTool(on ? "post" : "select")}
              openRoom={openRoom} setOpenRoom={setOpenRoom} toLevel={(id) => { change((s) => patchObject(s, object.id, { levelId: id })); setLevel(id); }} />
          ) : terrain ? (
            <div className="panel" key={terrain.id}>
              <h2>Gelände</h2>
              <div className="form pair">
                <Num label="Höhe (cm)" value={terrain.height} min={0.5} max={300} step={0.5} set={(height) => change((s) => patchTerrain(s, terrain.id, { height }), "height")} />
                <Num label="Beginnt bei (cm)" value={terrain.z} min={-300} max={300} step={0.5} set={(z) => change((s) => patchTerrain(s, terrain.id, { z }), "z")} />
              </div>
              <p className="hint">Häuser und Bäume darauf gehen mit.</p>
              <button type="button" className="danger" onClick={remove}>Löschen</button>
            </div>
          ) : track ? (
            <div className="panel" key={track.id}>
              <h2>Gleis</h2>
              <div className="form"><label className="check"><input type="checkbox" checked={track.closed} disabled={track.points.length < 3} onChange={(e) => change((s) => patchTrack(s, track.id, { closed: e.target.checked }))} /> Zum Kreis geschlossen</label></div>
              <p className="hint">Gleise sind im Plan nur Bild, geschaltet wird im Stellwerk.</p>
              <button type="button" className="danger" onClick={remove}>Löschen</button>
            </div>
          ) : <BoardPanel s={draft} levelId={levelId} change={change} pick={pick} addedLevel={setLevel} />}
        </div>
      </div>
    </div>
  );
}

const mainLevel = (s: Scenery) => s.levels.reduce((a, b) => (Math.abs(b.z) < Math.abs(a.z) ? b : a)).id;
const groundUnder = (scene: PlanScene, e: { clientX: number; clientY: number }, levelId: string): GroundAt => (h) => scene.groundAt(e.clientX, e.clientY, levelId, h);

/** Der Plan zum Anfassen. Beim Ziehen rückt nur das Objekt im Bild; in den Entwurf kommt es, wenn der Finger loslässt. */
function Stage({ draft, levelId, mode, object, sketch, glow, aim, tap, moved, dragging, children }: {
  draft: Scenery; levelId: string; mode: "3d" | "top"; object?: SceneryObject; sketch?: Parameters<PlanScene["setSketch"]>[0];
  /** Raum, dessen Fenster leuchten. */
  glow?: string;
  /** Ein Werkzeug ist gewählt: Antippen setzt, Ziehen verschiebt kein Objekt. */
  aim: boolean;
  tap: (scene: PlanScene, hit: string | undefined, e: { clientX: number; clientY: number }) => void;
  moved: (id: string, to: Point) => void;
  dragging: { current: boolean }; children?: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState<PlanScene>();
  const [gone, setGone] = useState<"none" | "lost">();
  const [attempt, setAttempt] = useState(0);
  const onLevel = (id: string) => draft.objects.some((o) => o.id === id && o.levelId === levelId);
  const now = useRef({ draft, levelId, object, aim, tap, moved, onLevel });
  now.current = { draft, levelId, object, aim, tap, moved, onLevel };

  useEffect(() => {
    let made: PlanScene;
    try {
      made = new PlanScene(host.current!, { pick: (id, e) => now.current.tap(made, id, e), lost: () => { setScene(undefined); setGone("lost"); }, pickable: (id) => now.current.onLevel(id) });
    } catch { setGone("none"); return; }
    setGone(undefined);
    setScene(made);
    return () => made.dispose();
  }, [attempt]);

  useEffect(() => { scene?.setScenery(draft); }, [scene, draft]);
  useEffect(() => { scene?.setMode(mode); }, [scene, mode]);
  useEffect(() => {
    const top = draft.levels.find((l) => l.id === levelId)!.z;
    for (const l of draft.levels) scene?.setLevelVisible(l.id, l.id === levelId || l.z < top);
  }, [scene, draft.levels, levelId]);
  useEffect(() => { scene?.select(object?.id); }, [scene, draft, object?.id]);
  useEffect(() => { scene?.setSketch(sketch); });
  useEffect(() => { scene?.setLights({ rev: 0, devices: [], lights: glow ? { [glow]: { on: true, bri: 100, status: "none" } } : {} }); }, [scene, glow]);

  useEffect(() => {
    if (!scene) return;
    const el = host.current!;
    let drag: { pointer: number; x: number; y: number; id: string; grip: Point; to?: Point } | undefined;
    const under = (e: PointerEvent) => groundUnder(scene, e, now.current.levelId);
    const end = (keep: boolean) => {
      const d = drag;
      if (!d) return;
      drag = undefined;
      dragging.current = false;
      scene.setDragging(false);
      if (keep && d.to) { now.current.moved(d.id, d.to); return; }
      const o = now.current.draft.objects.find((x) => x.id === d.id);
      if (o) scene.shiftObject(o.id, o.x, o.y, o.z);
    };
    // Vor OrbitControls entscheiden, wem der Finger gehört: dem gewählten Objekt oder der Ansicht
    const down = (e: PointerEvent) => {
      el.focus({ preventScroll: true }); // Felder übernehmen ihren Wert, Pfeiltasten gelten dem Plan
      if (drag) { end(false); return; }
      const { object: o, aim: placing, onLevel: here } = now.current;
      if (!o || placing || !e.isPrimary || e.button !== 0 || scene.objectAt(e.clientX, e.clientY, here) !== o.id) return;
      const g = under(e)(o.z);
      if (!g) return;
      drag = { pointer: e.pointerId, x: e.clientX, y: e.clientY, id: o.id, grip: [o.x - g[0], o.y - g[1]] };
      dragging.current = true;
      scene.setDragging(true);
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointer || (!drag.to && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= TAP_PX)) return;
      const { draft: s, levelId: l } = now.current, to = landing(s, l, under(e), drag.grip);
      if (!to) return;
      drag.to = to;
      const o = moveObject(s, drag.id, to).objects.find((x) => x.id === drag!.id);
      if (o) scene.shiftObject(o.id, o.x, o.y, o.z);
    };
    const up = (e: PointerEvent) => { if (e.pointerId === drag?.pointer) end(true); };
    const cancel = (e: PointerEvent) => { if (e.pointerId === drag?.pointer) end(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && drag) { end(false); e.stopImmediatePropagation(); } }; // sonst hebt es auch die Auswahl auf
    el.addEventListener("pointerdown", down, true);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    return () => {
      end(false);
      el.removeEventListener("pointerdown", down, true);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
    };
  }, [scene]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="plan-stage">
      <div ref={host} className={`plan-canvas${aim ? " aim" : ""}`} tabIndex={-1} role="application" aria-label="Plan der Anlage bearbeiten" />
      {gone && (
        <div className="scenery-empty">
          <span>{gone === "none" ? "Dieser Browser kann den 3D-Plan nicht zeichnen (WebGL fehlt oder ist abgeschaltet). Zum Bearbeiten bitte einen anderen Browser benutzen." : "Der Browser hat die Grafik beendet. Dein Entwurf ist noch da."}</span>
          {gone === "lost" && <button type="button" onClick={() => setAttempt(attempt + 1)}>Plan neu zeichnen</button>}
        </div>
      )}
      {!gone && children}
    </div>
  );
}

/* ---- Eigenschaften ---- */

/** Zahlenfeld, das halb Getipptes stehen lässt. `late` übernimmt erst beim Verlassen oder mit Enter. */
function Num({ label, value, set, min, max, step = 1, late }: { label: string; value: number; set: (n: number) => void; min: number; max: number; step?: number; late?: boolean }) {
  const [text, setText] = useState<string>();
  const read = (t: string) => { const n = Math.round(Number(t.replace(",", ".")) * 10) / 10; return t.trim() !== "" && Number.isFinite(n) && (step < 1 || late || Number.isInteger(n)) ? n : undefined; };
  const leave = () => {
    const n = text === undefined ? undefined : read(text);
    if (n !== undefined) { const c = Math.max(min, Math.min(max, n)); if (c !== value) set(c); }
    setText(undefined);
  };
  return (
    <label>{label}
      <input type="number" inputMode="decimal" min={min} max={max} step={step} value={text ?? String(value)} onBlur={leave} onKeyDown={(e) => { if (e.key === "Enter") leave(); }}
        onChange={(e) => { setText(e.target.value); const n = read(e.target.value); if (!late && n !== undefined && n >= min && n <= max) set(n); }} />
    </label>
  );
}

function ColorField({ label, value, standard, set }: { label: string; value?: string; standard: string; set: (c?: string) => void }) {
  return (
    <label>{label}
      <span className="color-field">
        <input type="color" value={value ?? standard} onChange={(e) => set(e.target.value)} />
        <button type="button" disabled={!value} onClick={() => set(undefined)}>Standard</button>
      </span>
    </label>
  );
}

function ObjectPanel({ s, o, change, duplicate, remove, posting, post, openRoom, setOpenRoom, toLevel }: {
  s: Scenery; o: SceneryObject; change: Change; duplicate: () => void; remove: () => void; posting: boolean; post: (on: boolean) => void;
  openRoom?: string; setOpenRoom: (id?: string) => void; toLevel: (id: string) => void;
}) {
  const patch = (p: Partial<SceneryObject>, key?: string) => change((d) => patchObject(d, o.id, p), key);
  const building = o.kind === "house" || o.kind === "hall", walls = building || o.kind === "church", lamps = o.kind === "lampGroup", posts = o.points?.length || 1;
  const wall = COLORS.mini[o.kind === "hall" ? "wall3" : walls ? "wall" : "street"];
  return (
    <>
      <div className="panel">
        <h2>{kindName(o)}</h2>
        <div className="form pair">
          {LIGHT_KINDS.includes(o.kind) && <label className="wide">Name <input value={o.name ?? ""} maxLength={60} placeholder={kindName(o)} onChange={(e) => patch({ name: e.target.value || undefined }, "name")} /></label>}
          {!lamps && <Num label={o.kind === "tree" ? "Breite (cm)" : "Länge (cm)"} value={o.w} min={0.5} max={500} step={0.5} set={(w) => patch(o.kind === "tree" ? { w, d: w } : { w }, "w")} />}
          {!lamps && o.kind !== "tree" && <Num label={walls ? "Tiefe (cm)" : "Breite (cm)"} value={o.d} min={0.5} max={500} step={0.5} set={(d) => patch({ d }, "d")} />}
          {building && <Num label="Etagen" value={o.floors ?? (o.kind === "hall" ? 1 : 2)} min={1} max={8} set={(floors) => patch({ floors }, "floors")} />}
          {walls && (
            <label>Dach
              <select value={o.roof ?? (o.kind === "hall" ? "schiefer" : "ziegel")} onChange={(e) => patch({ roof: e.target.value })}>
                {Object.keys(ROOFS).map((r) => <option key={r} value={r}>{ROOF_NAMES[r] ?? r}</option>)}
              </select>
            </label>
          )}
          {!lamps && o.kind !== "tree" && <ColorField label={walls ? "Wandfarbe" : "Farbe"} value={o.color} standard={wall} set={(color) => patch({ color }, "color")} />}
          {o.kind !== "tree" && (
            <label>Drehung {o.rot}°
              <span className="turn-keys">
                <button type="button" aria-label="15° nach links drehen" onClick={() => change((d) => rotateObject(d, o.id, -15))}>↺</button>
                <button type="button" aria-label="15° nach rechts drehen" title="Taste R" onClick={() => change((d) => rotateObject(d, o.id, 15))}>↻</button>
              </span>
            </label>
          )}
          {s.levels.length > 1 && (
            <label className="wide">Ebene
              <select value={o.levelId} onChange={(e) => toLevel(e.target.value)}>{s.levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
            </label>
          )}
        </div>
        {lamps && (
          <>
            <button type="button" className={`wide-key${posting ? " active" : ""}`} aria-pressed={posting} onClick={() => post(!posting)}>Leuchte hinzufügen</button>
            <p className="hint">{posts === 1 ? "1 Leuchte" : `${posts} Leuchten, sie schalten gemeinsam.`}{posts > 1 && <> <button type="button" className="linkish" onClick={() => change((d) => dropPost(d, o.id))}>Letzte wegnehmen</button></>}</p>
          </>
        )}
        <div className="row tight">
          <button type="button" onClick={duplicate}>Kopieren</button>
          <button type="button" className="danger" onClick={remove}>Löschen</button>
        </div>
      </div>
      {LIGHT_KINDS.includes(o.kind) && <RoomsPanel s={s} o={o} change={change} open={openRoom} setOpen={setOpenRoom} />}
    </>
  );
}

const ANY = "auto";
/** Welche Fenster zum Raum gehören, als eine Auswahl: „auto“ oder Etage und Teil. */
function windowChoices(o: SceneryObject): [string, string][] {
  if (o.kind === "church") return [["0 left", "Turm"], ["0 right", "Kirchenschiff"], ["0 all", "Turm und Schiff"]];
  return Array.from({ length: o.floors ?? (o.kind === "hall" ? 1 : 2) }, (_, f) => ([["all", "ganz"], ["left", "links"], ["right", "rechts"]] as const).map(([p, t]): [string, string] => [`${f} ${p}`, `${floorName(f)} ${t}`])).flat();
}

function RoomsPanel({ s, o, change, open, setOpen }: { s: Scenery; o: SceneryObject; change: Change; open?: string; setOpen: (id?: string) => void }) {
  const devices = useDevices();
  const rooms = s.lights.filter((l) => l.objectId === o.id), lamps = o.kind === "lampGroup", choices = windowChoices(o);
  const slots = roomSlots(o.kind === "church" ? 1 : o.floors ?? (o.kind === "hall" ? 1 : 2), rooms);
  const rewrite = (f: (rooms: Light[]) => Light[], key?: string) => change((d) => setRooms(d, o.id, f(d.lights.filter((l) => l.objectId === o.id))), key);
  const add = () => {
    const id = newId(), taken = new Set(rooms.map((r) => r.name));
    let n = rooms.length + 1;
    while (taken.has(`Raum ${n}`)) n++;
    rewrite((list) => [...list, { id, objectId: o.id, name: lamps ? "Alle Leuchten" : `Raum ${n}` }]);
    setOpen(id);
  };
  return (
    <div className="panel">
      <h2>{lamps ? "Licht" : "Räume"}</h2>
      <ul className="room-list">
        {rooms.map((r, i) => {
          const patch = (p: Partial<Light>, key?: string) => rewrite((list) => list.map((l) => {
            if (l.id !== r.id) return l;
            const n = { ...l, ...p };
            for (const k of Object.keys(p) as (keyof Light)[]) if (p[k] === undefined) delete n[k];
            return n;
          }), key && `${key} ${r.id}`);
          const own = r.floor === undefined ? ANY : `${r.floor} ${r.part ?? "all"}`, auto = slots[i]!;
          const clash = ledClash(s, r);
          return (
            <li key={r.id} className={open === r.id ? "open" : ""}>
              <button type="button" className="room-key" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? undefined : r.id)}>
                <span>{r.name || "Ohne Namen"}</span>
                <small className={clash ? "warn" : ""}>{clash ? `LED ${clash.led} doppelt` : outputText(r, devices.list)}</small>
              </button>
              {open === r.id && (
                <div className="form">
                  <label>Name <input value={r.name} maxLength={60} className={r.name.trim() ? "" : "invalid"} onChange={(e) => patch({ name: e.target.value }, "room")} /></label>
                  {!lamps && (
                    <label>Fenster
                      <select value={own} onChange={(e) => { const [f, part] = e.target.value.split(" "); patch(e.target.value === ANY ? { floor: undefined, part: undefined } : { floor: Number(f), part: part as Light["part"] }); }}>
                        <option value={ANY}>automatisch{own === ANY ? ` (${choices.find(([v]) => v === `${auto.floor} ${auto.part}`)?.[1] ?? "geteilt"})` : ""}</option>
                        {choices.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
                      </select>
                    </label>
                  )}
                  <ColorField label="Lichtfarbe" value={r.color} standard={WARM} set={(color) => patch({ color }, "glow")} />
                  <Connection s={s} light={r} count={lamps ? o.points?.length || 1 : 1} devices={devices} set={(output, key) => patch({ output }, key)} />
                  {clash && <p className="hint warn" role="alert">LED {clash.led} gehört schon zu {lightPlace(s, clash.light)}. So lässt sich der Plan nicht speichern.</p>}
                  <button type="button" className="danger" onClick={() => { rewrite((list) => list.filter((l) => l.id !== r.id)); setOpen(undefined); }}>{lamps ? "Licht entfernen" : "Raum entfernen"}</button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!(lamps && rooms.length) && <button type="button" className="wide-key" disabled={s.lights.length >= LIMITS.lights} onClick={add}>{lamps ? "Licht hinzufügen" : "Raum hinzufügen"}</button>}
    </div>
  );
}

/* ---- Anschluss ---- */

interface Devices { list?: Device[]; error?: string }
function useDevices(): Devices {
  const [devices, setDevices] = useState<Devices>({});
  useEffect(() => { api<Device[]>("GET", "/api/light-devices").then((list) => setDevices({ list }), (e: Error) => setDevices({ error: e.message })); }, []);
  return devices;
}

function outputText({ output: o }: Light, devices: Device[] = []): string {
  if (!o) return "nicht angeschlossen";
  if (o.type !== "wled") return `Z21, Adresse ${o.address}`;
  return `${devices.find((d) => d.id === o.deviceId)?.name ?? "WLED"}, LED ${formatLeds(o.leds)}`;
}

/** Womit der Raum leuchtet. Die Auswahl nennt je Ziel einen Eintrag (`Art:Id`), weitere Arten kommen als eigene Einträge dazu. */
function Connection({ s, light, count, devices, set }: { s: Scenery; light: Light; count: number; devices: Devices; set: (o: Light["output"], key?: string) => void }) {
  const o = light.output, list = devices.list ?? [];
  const value = !o ? "" : o.type === "wled" ? `wled:${o.deviceId}` : o.type;
  const known = !o || (o.type === "wled" && list.some((d) => d.id === o.deviceId));
  const choose = (v: string) => {
    if (!v) { set(undefined); return; }
    const deviceId = v.slice(v.indexOf(":") + 1), from = Math.min(nextLed(s, deviceId), 1200 - count);
    set({ type: "wled", deviceId, leds: [[from, from + count - 1]] });
  };
  return (
    <>
      <label>Anschluss
        <select value={value} onChange={(e) => choose(e.target.value)}>
          <option value="">nicht angeschlossen</option>
          {!known && <option value={value}>{o!.type === "wled" ? (devices.list ? "Gerät fehlt" : "WLED") : outputText(light)}</option>}
          {list.map((d) => <option key={d.id} value={`wled:${d.id}`}>{d.name}</option>)}
        </select>
      </label>
      {o?.type === "wled" && <Leds key={o.deviceId} leds={o.leds} set={(leds) => set({ ...o, leds }, "leds")} />}
      {devices.error ? <p className="hint warn">Lichtgeräte konnten nicht geladen werden: {devices.error}</p>
        : devices.list?.length === 0 && <p className="hint">Es ist noch kein Lichtgerät eingerichtet. Der Raum lässt sich trotzdem anlegen und später anschließen.</p>}
    </>
  );
}

/** Lesbares gilt sofort; was beim Verlassen unlesbar ist, wird gemeldet und nicht übernommen. */
function Leds({ leds, set }: { leds: [number, number][]; set: (l: [number, number][]) => void }) {
  const [text, setText] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const type = (t: string) => {
    setText(t);
    setProblem(undefined);
    try { set(parseLeds(t)); } catch { /* halb getippt */ }
  };
  const leave = () => {
    if (text !== undefined) try { parseLeds(text); } catch (e) { setProblem(`Nicht übernommen: ${(e as Error).message}`); }
    setText(undefined);
  };
  return (
    <label>LEDs, gezählt ab 0 wie in WLED
      <input value={text ?? formatLeds(leds)} className={problem ? "invalid" : ""} autoComplete="off" onBlur={leave} onKeyDown={(e) => { if (e.key === "Enter") leave(); }} onChange={(e) => type(e.target.value)} />
      {problem && <span className="warn" role="alert">{problem}</span>}
    </label>
  );
}

/* ---- Grundfläche, Ebenen, Gelände und Gleise ---- */

function BoardPanel({ s, levelId, change, pick, addedLevel }: { s: Scenery; levelId: string; change: Change; pick: (id: string) => void; addedLevel: (id: string) => void }) {
  const paths = [...s.terrain.filter((t) => t.levelId === levelId).map((t, i) => ({ id: t.id, name: `Gelände ${i + 1}`, text: `${t.height} cm hoch` })),
    ...s.tracks.filter((t) => t.levelId === levelId).map((t, i) => ({ id: t.id, name: `Gleis ${i + 1}`, text: t.closed ? "Kreis" : "offen" }))];
  return (
    <>
      <div className="panel">
        <h2>Grundfläche</h2>
        <div className="form pair">
          <Num label="Breite (cm)" value={s.board.w} min={1} max={LIMITS.board} late set={(w) => change((d) => setBoard(d, { ...d.board, w }))} />
          <Num label="Tiefe (cm)" value={s.board.d} min={1} max={LIMITS.board} late set={(d) => change((p) => setBoard(p, { ...p.board, d }))} />
        </div>
      </div>
      <div className="panel">
        <h2>Ebenen</h2>
        {s.levels.map((l) => (
          <div className="form level-row" key={l.id}>
            <label>Name <input value={l.name} maxLength={60} className={l.name.trim() ? "" : "invalid"} onChange={(e) => change((d) => patchLevel(d, l.id, { name: e.target.value }), `level ${l.id}`)} /></label>
            <Num label="Höhe (cm)" value={l.z} min={-300} max={300} set={(z) => change((d) => patchLevel(d, l.id, { z }), `height ${l.id}`)} />
            {s.levels.length > 1 && <button type="button" className="danger" disabled={!levelEmpty(s, l.id)} aria-label={`Ebene ${l.name} löschen`} title={levelEmpty(s, l.id) ? "Ebene löschen" : "Nur leere Ebenen lassen sich löschen"} onClick={() => change((d) => removeLevel(d, l.id))}><UiIcon name="close" /></button>}
          </div>
        ))}
        <button type="button" className="wide-key" onClick={() => change((d) => { const made = addLevel(d); addedLevel(made.id); return made.scenery; })}>Ebene hinzufügen</button>
      </div>
      {paths.length > 0 && (
        <div className="panel">
          <h2>Gelände und Gleise</h2>
          <ul className="room-list">
            {paths.map((p) => <li key={p.id}><button type="button" className="room-key" onClick={() => pick(p.id)}><span>{p.name}</span><small>{p.text}</small></button></li>)}
          </ul>
        </div>
      )}
    </>
  );
}
