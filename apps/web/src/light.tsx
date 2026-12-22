import { useMemo, useState } from "react";
import { api, type StationState } from "./api";
import { places, useLighting } from "./light-data";
import { LightList, LightPanel } from "./light-panel";

type Run = (p: Promise<unknown>) => Promise<void>;

/** Register „Licht“: links die Häuser und Laternen, rechts (am Handy unten) die Räume des gewählten. */
export function LightTab({ state, run, toAdmin }: { state?: StationState; run: Run; toAdmin?: (page: string) => void }) {
  const { scenery, lighting, error } = useLighting(state);
  const [selected, setSelected] = useState<string>();
  const all = useMemo(() => (scenery && lighting ? places(scenery, lighting) : []), [scenery, lighting]);
  const place = all.find((p) => p.object.id === selected);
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
  const close = () => {
    setSelected(undefined);
    if (place) document.getElementById(`light-${place.object.id}`)?.focus({ preventScroll: true });
  };
  return (
    <section className={`light${place ? " open" : ""}`} aria-label="Licht">
      <div className="panel light-main">
        <div className="head">
          <h2>Licht</h2>
          <button type="button" onClick={() => void run(api("POST", "/api/lighting/off"))}>Alles aus</button>
        </div>
        {failed}
        <LightList places={all} select={setSelected} selected={place?.object.id} />
      </div>
      {place && <LightPanel place={place} run={run} close={close} />}
    </section>
  );
}
