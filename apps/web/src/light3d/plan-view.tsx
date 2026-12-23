import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Scenery } from "@openstellwerk/scenery";
import type { LightingView, StationState } from "../api";
import { useModelTime } from "../timetable";
import { daylightAt } from "./looks";
import { PlanScene, type Look } from "./view";

type Mode = "3d" | "top";
const stored = <T extends string>(key: string, allowed: readonly T[]): T | undefined => {
  try { const v = localStorage.getItem(key); return allowed.find((a) => a === v); } catch { return undefined; }
};
const store = (key: string, v: string) => { try { localStorage.setItem(key, v); } catch { /* private mode */ } };
const LOOK = "openstellwerk.planLook", MODE = "openstellwerk.planMode";
const DAY = 86400;
const STOPPED = { running: false, factor: 1, baseModel: 0, baseReal: 0 };

export interface PlanViewProps {
  scenery: Scenery; lighting: LightingView; timetable: StationState["timetable"];
  selected?: string;
  /** Objekte mit Licht; durch die übrigen geht das Antippen hindurch. */
  pickable: (objectId: string) => boolean;
  select: (objectId?: string) => void;
  /** Hier gibt es kein Bild (mehr). */
  failed: (why: "none" | "lost" | "load") => void;
  /** Liegt über dem Bild: die Raumtafel. */
  children?: ReactNode;
}

/** Der Plan in 3D mit Ansicht, Darstellung und Ebenen. Einziger Einstieg in three.js, nur per `React.lazy` laden. */
export default function PlanView({ scenery, lighting, timetable, selected, pickable, select, failed, children }: PlanViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const [plan, setPlan] = useState<PlanScene>();
  const [look, setLook] = useState<Look>(() => stored(LOOK, ["mini", "pult"]) ?? "mini");
  const [mode, setMode] = useState<Mode>(() => stored(MODE, ["3d", "top"]) ?? (window.innerWidth < 620 ? "top" : "3d"));
  const [off, setHidden] = useState<string[]>([]);
  // Eine einzige Ebene hat keine Taste zum Einblenden, sie ist immer zu sehen
  const hidden = useMemo(() => (scenery.levels.length > 1 ? off.filter((id) => scenery.levels.some((l) => l.id === id)) : []), [scenery, off]);
  const now = useRef({ pickable, select, failed });
  now.current = { pickable, select, failed };

  useEffect(() => {
    let scene: PlanScene;
    try {
      scene = new PlanScene(host.current!, { pick: (id) => now.current.select(id), lost: () => now.current.failed("lost"), pickable: (id) => now.current.pickable(id) });
    } catch {
      now.current.failed("none");
      return;
    }
    setPlan(scene);
    return () => scene.dispose();
  }, []);

  const clock = timetable?.clock ?? STOPPED;
  const model = useModelTime(clock, timetable?.serverNow);
  const daylight = clock.running ? daylightAt((model % DAY) / 60) : 1;

  // Reihenfolge: erst der Plan, alles Weitere bezieht sich darauf
  useEffect(() => { plan?.setScenery(scenery); }, [plan, scenery]);
  useEffect(() => { plan?.setMode(mode); }, [plan, mode]);
  useEffect(() => { plan?.setLook(look); }, [plan, look]);
  useEffect(() => { plan?.setDaylight(daylight); }, [plan, daylight]);
  useEffect(() => { plan?.setLights(lighting); }, [plan, lighting]);
  useEffect(() => { for (const l of scenery.levels) plan?.setLevelVisible(l.id, !hidden.includes(l.id)); }, [plan, scenery, hidden]);
  useEffect(() => { plan?.select(selected); }, [plan, scenery, selected]);

  useEffect(() => {
    // Am Rechner liegt die Tafel über dem Bild, am Handy darunter (dann ist die Bühne nicht ihr Bezug)
    const stage = host.current!.parentElement!, panel = stage.querySelector<HTMLElement>(".light-panel");
    plan?.reveal(selected, panel?.offsetParent === stage ? panel.offsetLeft : undefined);
  }, [plan, selected]);

  const pickMode = (m: Mode) => { if (m === mode) plan?.setMode(m); setMode(m); store(MODE, m); };
  const pickLook = (l: Look) => { setLook(l); store(LOOK, l); };
  return (
    <>
      <div className="plan-tools">
        <div className="plan-keys" role="group" aria-label="Ansicht">
          {([["3d", "3D"], ["top", "Von oben"]] as const).map(([id, label]) => (
            <button key={id} type="button" className={mode === id ? "active" : ""} aria-pressed={mode === id}
              title={mode === id ? "Ausschnitt zurücksetzen" : undefined} onClick={() => pickMode(id)}>{label}</button>
          ))}
        </div>
        <div className="plan-keys" role="group" aria-label="Darstellung">
          {([["mini", "Miniatur"], ["pult", "Stelltisch"]] as const).map(([id, label]) => (
            <button key={id} type="button" className={look === id ? "active" : ""} aria-pressed={look === id} onClick={() => pickLook(id)}>{label}</button>
          ))}
        </div>
        {scenery.levels.length > 1 && (
          <div className="plan-keys" role="group" aria-label="Sichtbare Ebenen">
            {scenery.levels.map((l) => {
              const on = !hidden.includes(l.id);
              return <button key={l.id} type="button" className={on ? "active" : ""} aria-pressed={on} title={on ? "Ebene ausblenden" : "Ebene einblenden"}
                onClick={() => setHidden(on ? [...hidden, l.id] : hidden.filter((h) => h !== l.id))}>{l.name}</button>;
            })}
          </div>
        )}
      </div>
      <div className="plan-stage">
        <div ref={host} id="light-plan" className="plan-canvas" role="img" tabIndex={-1} aria-label="Plan der Anlage. Mit Tastatur und Vorleseprogramm geht es über die Liste." />
        {children}
      </div>
    </>
  );
}
