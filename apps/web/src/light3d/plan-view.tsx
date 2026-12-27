import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Scenery } from "@openstellwerk/scenery";
import type { LightingView, StationState } from "../api";
import { useModelTime } from "../model-time";
import { placeName, type Place } from "../light-data";
import { UiIcon } from "../ui-icon";
import { daylightAt } from "./looks";
import { PlanScene, type Look } from "./view";

type Mode = "3d" | "top";
const stored = <T extends string>(key: string, allowed: readonly T[]): T | undefined => {
  try { const v = localStorage.getItem(key); return allowed.find((a) => a === v); } catch { return undefined; }
};
const store = (key: string, v: string) => { try { localStorage.setItem(key, v); } catch { /* private mode */ } };
const LOOK = "openstellwerk.planLook", MODE = "openstellwerk.planMode";
/** Was „Tageslicht“ zeigt: die Fahrplanuhr oder fest eingestellt. Ändert nur das Bild, kein Licht. */
type Daylight = "clock" | "day" | "evening";
const LIGHT = "openstellwerk.planLight", NAMES = "openstellwerk.planNames", TIP = "openstellwerk.planHoldTip", EVENING = 0.15;
const DAY = 86400;
const STOPPED = { running: false, factor: 1, baseModel: 0, baseReal: 0 };

export interface PlanViewProps {
  scenery: Scenery; lighting: LightingView; timetable: StationState["timetable"];
  selected?: string;
  /** Objekte mit Licht; durch die übrigen geht das Antippen hindurch. */
  pickable: (objectId: string) => boolean;
  select: (objectId?: string) => void;
  /** Häuser und Laternen mit Licht, für die Schilder. */
  places: Place[];
  /** Langes Drücken: das ganze Haus an oder aus. */
  toggle: (objectId: string) => void;
  /** Hier gibt es kein Bild (mehr). */
  failed: (why: "none" | "lost" | "load") => void;
  /** Liegt über dem Bild: die Raumtafel. */
  children?: ReactNode;
}

/** Der Plan in 3D mit Ansicht, Darstellung und Ebenen. Einziger Einstieg in three.js, nur per `React.lazy` laden. */
export default function PlanView({ scenery, lighting, timetable, selected, pickable, select, places, toggle, failed, children }: PlanViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const [plan, setPlan] = useState<PlanScene>();
  const [look, setLook] = useState<Look>(() => stored(LOOK, ["mini", "pult"]) ?? "mini");
  const [mode, setMode] = useState<Mode>(() => stored(MODE, ["3d", "top"]) ?? (window.innerWidth < 620 ? "top" : "3d"));
  const [light, setLight] = useState<Daylight>(() => stored(LIGHT, ["clock", "day", "evening"]) ?? "clock");
  const [names, setNames] = useState(() => stored(NAMES, ["on", "off"]) !== "off");
  const [tipped, setTipped] = useState(() => stored(TIP, ["1"]) === "1");
  const [off, setHidden] = useState<string[]>([]);
  // Eine einzige Ebene hat keine Taste zum Einblenden, sie ist immer zu sehen
  const hidden = useMemo(() => (scenery.levels.length > 1 ? off.filter((id) => scenery.levels.some((l) => l.id === id)) : []), [scenery, off]);
  const now = useRef({ pickable, select, toggle, failed });
  now.current = { pickable, select, toggle, failed };

  useEffect(() => {
    let scene: PlanScene;
    try {
      scene = new PlanScene(host.current!, { pick: (id) => now.current.select(id), lost: () => now.current.failed("lost"), pickable: (id) => now.current.pickable(id),
        hold: (id) => { navigator.vibrate?.(15); setTipped(true); store(TIP, "1"); now.current.toggle(id); } });
    } catch {
      now.current.failed("none");
      return;
    }
    setPlan(scene);
    return () => scene.dispose();
  }, []);

  const clock = timetable?.clock ?? STOPPED;
  const model = useModelTime(clock, timetable?.serverNow);
  const daylight = light === "day" ? 1 : light === "evening" ? EVENING : clock.running ? daylightAt((model % DAY) / 60) : 1;

  // Reihenfolge: erst der Plan, alles Weitere bezieht sich darauf
  useEffect(() => { plan?.setScenery(scenery); }, [plan, scenery]);
  useEffect(() => { plan?.setMode(mode); }, [plan, mode]);
  useEffect(() => { plan?.setLook(look); }, [plan, look]);
  useEffect(() => { plan?.setDaylight(daylight); }, [plan, daylight]);
  useEffect(() => { plan?.setLights(lighting); }, [plan, lighting]);
  useEffect(() => { for (const l of scenery.levels) plan?.setLevelVisible(l.id, !hidden.includes(l.id)); }, [plan, scenery, hidden]);
  useEffect(() => { plan?.setLabels(names ? places.map((p) => ({ id: p.object.id, text: placeName(p.object), lit: p.lit > 0, below: p.object.kind === "lampGroup" })) : []); }, [plan, scenery, places, names]);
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
        <ViewMenu>
          <Choice label="Tageslicht im Bild" value={light} set={(v) => { setLight(v); store(LIGHT, v); }} options={[["clock", "Fahrplanuhr"], ["day", "Tag"], ["evening", "Abend"]]} />
          <Choice label="Darstellung" value={look} set={pickLook} options={[["mini", "Miniatur"], ["pult", "Stelltisch"]]} />
          <div className="view-group" role="group" aria-label="Einblenden">
            <span>Einblenden</span>
            <div className="eyes">
            <Eye on={names} name="Namen" set={(on) => { setNames(on); store(NAMES, on ? "on" : "off"); }} />
            {scenery.levels.length > 1 && scenery.levels.map((l) => {
              const on = !hidden.includes(l.id);
              return <Eye key={l.id} on={on} name={l.name} set={() => setHidden(on ? [...hidden, l.id] : hidden.filter((h) => h !== l.id))} />;
            })}
            </div>
          </div>
        </ViewMenu>
      </div>
      <div className="plan-stage">
        <div ref={host} id="light-plan" className="plan-canvas" role="img" tabIndex={-1} aria-label="Plan der Anlage. Mit Tastatur und Vorleseprogramm geht es über die Liste." />
        {!tipped && !selected && (
          <p className="plan-tip"><span>Antippen öffnet ein Haus, langes Drücken schaltet es ganz an oder aus.</span>
            <button type="button" className="icon-button" aria-label="Hinweis schließen" onClick={() => { setTipped(true); store(TIP, "1"); }}><UiIcon name="close" /></button></p>
        )}
        {children}
      </div>
    </>
  );
}

/** „Ansicht“: was selten gebraucht wird und nur das Bild betrifft. */
function ViewMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null), key = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  return (
    <div className="view-menu" ref={root} onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); key.current?.focus(); } }}>
      <button type="button" ref={key} aria-expanded={open} onClick={() => setOpen(!open)}><UiIcon name="eye" />Ansicht</button>
      {open && <div className="view-sheet">{children}</div>}
    </div>
  );
}

function Choice<T extends string>({ label, value, set, options }: { label: string; value: T; set: (v: T) => void; options: [T, string][] }) {
  return (
    <div className="view-group" role="group" aria-label={label}>
      <span>{label}</span>
      <div className="plan-keys">{options.map(([id, text]) => <button key={id} type="button" className={value === id ? "active" : ""} aria-pressed={value === id} onClick={() => set(id)}>{text}</button>)}</div>
    </div>
  );
}

/** Ein- und ausblenden, mit Auge: sieht mit Absicht anders aus als eine Auswahl. */
function Eye({ on, name, set }: { on: boolean; name: string; set: (on: boolean) => void }) {
  return <button type="button" className={`eye${on ? "" : " off"}`} role="switch" aria-checked={on} onClick={() => set(!on)}><UiIcon name={on ? "eye" : "eyeOff"} />{name}</button>;
}
