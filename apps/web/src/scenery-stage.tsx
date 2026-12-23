import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Point, Scenery, SceneryObject } from "@openstellwerk/scenery";
import { PlanScene, TAP_PX } from "./light3d/view";
import { landing, moveObject, type GroundAt } from "./scenery-edit";

export const groundUnder = (scene: PlanScene, e: { clientX: number; clientY: number }, levelId: string): GroundAt => (h) => scene.groundAt(e.clientX, e.clientY, levelId, h);

/** Der Plan zum Anfassen. Beim Ziehen rückt nur das Objekt im Bild; in den Entwurf kommt es, wenn der Finger loslässt. */
export function Stage({ draft, levelId, mode, object, sketch, glow, aim, ghost, tap, moved, dragging, children }: {
  draft: Scenery; levelId: string; mode: "3d" | "top"; object?: SceneryObject; sketch?: Parameters<PlanScene["setSketch"]>[0];
  /** Raum, dessen Fenster leuchten. */
  glow?: string;
  /** Ein Werkzeug ist gewählt: Antippen setzt, Ziehen verschiebt kein Objekt. */
  aim: boolean;
  /** Umriss dessen, was ein Klick hier setzen würde; nur mit der Maus, ein Finger schwebt nicht. */
  ghost?: (groundAt: GroundAt) => Parameters<PlanScene["setSketch"]>[0];
  tap: (scene: PlanScene, hit: string | undefined, e: { clientX: number; clientY: number }) => void;
  moved: (id: string, to: Point) => void;
  dragging: { current: boolean }; children?: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState<PlanScene>();
  const [gone, setGone] = useState<"none" | "lost">();
  const [attempt, setAttempt] = useState(0);
  const onLevel = (id: string) => draft.objects.some((o) => o.id === id && o.levelId === levelId);
  const now = useRef({ draft, levelId, object, aim, ghost, sketch, tap, moved, onLevel });
  now.current = { draft, levelId, object, aim, ghost, sketch, tap, moved, onLevel };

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
  /** Wo die Maus zuletzt über dem Plan stand: Neu gezeichnet wird auch, wenn sie stillsteht. */
  const hovered = useRef<{ clientX: number; clientY: number }>();
  useEffect(() => { scene?.setSketch(ghost && hovered.current ? ghost(groundUnder(scene, hovered.current, levelId)) : sketch); });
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
    const hover = (e: PointerEvent) => { if (e.pointerType !== "mouse") return; const { ghost: f } = now.current; hovered.current = e; if (f && !e.buttons) scene.setSketch(f(under(e))); };
    const leave = () => { hovered.current = undefined; if (now.current.ghost) scene.setSketch(now.current.sketch); };
    const cancel = (e: PointerEvent) => { if (e.pointerId === drag?.pointer) end(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && drag) { end(false); e.stopImmediatePropagation(); } }; // sonst hebt es auch die Auswahl auf
    el.addEventListener("pointerdown", down, true);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointermove", hover);
    el.addEventListener("pointerleave", leave);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    return () => {
      end(false);
      el.removeEventListener("pointerdown", down, true);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointermove", hover);
      el.removeEventListener("pointerleave", leave);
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
