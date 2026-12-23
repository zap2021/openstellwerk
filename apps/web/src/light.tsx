import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { api, type StationState } from "./api";
import { places, useLighting } from "./light-data";
import { LightList, LightPanel, switchPlace } from "./light-panel";
import type { PlanViewProps } from "./light3d/plan-view";

type Run = (p: Promise<unknown>) => Promise<void>;

type NoPlan = "none" | "lost" | "load";
const NO_PLAN: Record<NoPlan, string> = {
  none: "Dieser Browser kann den 3D-Plan nicht zeichnen (WebGL fehlt oder ist abgeschaltet). Alles geht auch über die Liste.",
  lost: "Der Browser hat die Grafik für den 3D-Plan beendet. Mit „Plan“ versuchst du es noch einmal, alles geht auch über die Liste.",
  load: "Der 3D-Plan konnte nicht geladen werden. Lade die Seite neu, wenn die Verbindung wieder da ist. Alles geht auch über die Liste.",
};

/** three.js kommt erst, wenn jemand den Plan sieht. */
const PlanView = lazy(() => import("./light3d/plan-view").catch(() => ({
  default: function PlanMissing({ failed }: PlanViewProps) {
    useEffect(() => failed("load"), []); // eslint-disable-line react-hooks/exhaustive-deps
    return <></>;
  },
})));

const VIEW = "openstellwerk.lightView";
const storedList = () => { try { return localStorage.getItem(VIEW) === "list"; } catch { return false; } };

/** Hier kommt die Raumtafel von unten; dieselbe Bedingung steht in styles.css. */
const SHEET = "(max-width: 600px), (max-width: 900px) and (orientation: portrait)";
const UNDO_MS = 8000;

/** Register „Licht“: Plan oder Liste der Häuser und Laternen, rechts (am Handy unten) die Räume des gewählten. */
export function LightTab({ state, run, toAdmin }: { state?: StationState; run: Run; toAdmin?: (page: string) => void }) {
  const { scenery, lighting, error } = useLighting(state);
  const [selected, setSelected] = useState<string>();
  const all = useMemo(() => (scenery && lighting ? places(scenery, lighting) : []), [scenery, lighting]);
  const place = all.find((p) => p.object.id === selected);
  const [list, setList] = useState(storedList);
  const [noPlan, setNoPlan] = useState<NoPlan>();
  const planShown = !list && !noPlan;
  // Am Handy steht der Plan weit unten: beim Öffnen der Tafel nach oben holen, sonst liegt sie genau darüber
  const open = !!place;
  useEffect(() => {
    if (open && planShown && window.matchMedia(SHEET).matches) document.getElementById("light-plan")?.parentElement?.scrollIntoView({ block: "start" });
  }, [open, planShown]);
  /** Was „Alles aus“ ausgeschaltet hat, solange es sich zurücknehmen lässt. */
  const [undo, setUndo] = useState<string[]>();
  useEffect(() => {
    if (!undo) return;
    const h = setTimeout(() => setUndo(undefined), UNDO_MS);
    return () => clearTimeout(h);
  }, [undo]);
  const show = (what: "plan" | "list") => {
    setNoPlan(undefined);
    setList(what === "list");
    try { localStorage.setItem(VIEW, what); } catch { /* private mode */ }
  };
  const failed = error && <p className="hint warn" role="alert">Das Licht konnte nicht geladen werden: {error} Es wird weiter versucht.</p>;
  if (!scenery || !lighting) return <div className="panel">{failed || <p className="hint" role="status">Licht wird geladen …</p>}</div>;
  if (!scenery.lights.length) {
    const planned = scenery.objects.length > 0;
    return (
      <div className="panel notready">
        {failed}
        <h2>{planned ? "Im Plan ist noch kein Licht" : "Noch kein Plan der Anlage"}</h2>
        <p className="hint">Im Plan stehen Häuser und Laternen mit ihren Lichtern. Danach schaltest du sie hier.{toAdmin ? "" : " Den Plan legt ein Administrator in der Verwaltung an."}</p>
        {toAdmin && <div className="row"><button type="button" className="active" onClick={() => toAdmin("scenery")}>{planned ? "Plan bearbeiten" : "Plan anlegen"}</button></div>}
      </div>
    );
  }
  const allOff = () => {
    const lit = all.flatMap((p) => p.lights.filter(({ view }) => view.on).map(({ light }) => light.id));
    void run(api("POST", "/api/lighting/off").then(() => { if (lit.length) setUndo(lit); }));
  };
  const allBack = () => {
    const ids = undo!.filter((id) => lighting.lights[id]); // inzwischen kann ein Raum aus dem Plan sein
    setUndo(undefined);
    if (ids.length) void run(api("POST", "/api/lights", { ids, on: true }));
  };
  const toggle = (id: string) => { const p = all.find((x) => x.object.id === id); if (p) void run(switchPlace(p)); };
  const close = () => {
    setSelected(undefined);
    if (place) (document.getElementById(`light-${place.object.id}`) ?? document.getElementById("light-plan"))?.focus({ preventScroll: true });
  };
  const panel = place && <LightPanel place={place} run={run} close={close} />;
  return (
    <section className={`light${place ? " open" : ""}${planShown ? " with-plan" : ""}`} aria-label="Licht">
      <div className="panel light-main">
        <div className="head">
          <h2>Licht</h2>
          <div className="plan-keys" role="group" aria-label="Plan oder Liste">
            <button type="button" className={planShown ? "active" : ""} aria-pressed={planShown} onClick={() => show("plan")}>Plan</button>
            <button type="button" className={planShown ? "" : "active"} aria-pressed={!planShown} onClick={() => show("list")}>Liste</button>
          </div>
          <button type="button" onClick={allOff}>Alles aus</button>
        </div>
        {failed}
        {planShown ? (
          <Suspense fallback={<p className="hint plan-stage" role="status">Plan wird geladen …</p>}>
            <PlanView scenery={scenery} lighting={lighting} timetable={state?.timetable} selected={place?.object.id} pickable={(id) => all.some((p) => p.object.id === id)}
              select={setSelected} places={all} toggle={toggle} failed={setNoPlan}>{panel}</PlanView>
          </Suspense>
        ) : <>
          {noPlan && <p className="hint warn" role="status">{NO_PLAN[noPlan]}</p>}
          <LightList places={all} select={setSelected} toggle={toggle} selected={place?.object.id} />
        </>}
      </div>
      {!planShown && panel}
      {undo && <div className="light-undo" role="status"><span>Alles ausgeschaltet.</span><button type="button" onClick={allBack}>Rückgängig</button></div>}
    </section>
  );
}
