import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Light } from "@openstellwerk/scenery";
import { api, type LightView } from "./api";
import { Trailing } from "./command";
import { kindName, lightLabel, placeName, statusText, type Place } from "./light-data";
import { UiIcon } from "./ui-icon";

type Run = (p: Promise<unknown>) => Promise<void>;
const post = (url: string, body?: unknown) => api("POST", url, body);

/** So lange gilt nach dem letzten Ziehen der eigene Wert, danach wieder der des Servers. */
const OWN_VALUE_MS = 1500;

const count = (p: Place) => `${p.on} von ${p.lights.length} an`;

/** Raumtafel: am Rechner rechts neben dem Plan, auf dem Handy von unten. */
export function LightPanel({ place, run, close }: { place: Place; run: Run; close: () => void }) {
  const { object, lights, on } = place;
  const heading = useRef<HTMLHeadingElement>(null);
  // Mit der Tastatur geht es in der Tafel weiter, nicht hinter dem gewählten Haus in der Liste
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [object.id]);
  return (
    <aside className="panel light-panel" aria-label={`Licht: ${placeName(object)}`} onKeyDown={(e) => { if (e.key === "Escape") close(); }}>
      <div className="light-panel-head">
        <div>
          <h2 ref={heading} tabIndex={-1}>{placeName(object)}</h2>
          <p className="hint">{object.name ? `${kindName(object)} · ` : ""}{count(place)}</p>
        </div>
        <button type="button" className="icon-button" aria-label="Schließen" title="Schließen" onClick={close}><UiIcon name="close" /></button>
      </div>
      <button type="button" className={`light-all${on ? " active" : ""}`}
        onClick={() => void run(post(`/api/scenery/objects/${encodeURIComponent(object.id)}/lights`, { on: !on }))}>{on ? "Alles ausschalten" : "Alles einschalten"}</button>
      <ul className="light-rooms">
        {lights.map(({ light, view }) => <Room key={light.id} light={light} view={view} run={run} />)}
      </ul>
    </aside>
  );
}

function Room({ light, view, run }: { light: Light; view: LightView; run: Run }) {
  const url = `/api/lights/${encodeURIComponent(light.id)}`;
  const problem = statusText(view);
  const dimmable = !light.output || light.output.type === "wled"; // ein Schaltdecoder kennt nur an und aus
  return (
    <li className={`light-room${view.on ? " on" : ""}`}>
      <button type="button" className={view.on ? "active" : ""} aria-pressed={view.on} onClick={() => void run(post(url, { on: !view.on }))}>
        <i className={view.on && view.status === "ok" ? "lit" : ""} style={{ "--glow": view.color ?? light.color } as CSSProperties} aria-hidden="true" />
        <span>{light.name}{problem && <small className={view.status === "none" ? "" : "warn"}>{problem}</small>}</span>
        <em>{lightLabel(view)}</em>
      </button>
      {dimmable && <Brightness name={light.name} bri={view.bri} send={(bri) => void run(post(url, { bri }))} />}
    </li>
  );
}

/** Zeigt beim Ziehen sofort den Wert unter dem Finger; ändert nur die Helligkeit, ein dunkler Raum bleibt aus. */
function Brightness({ name, bri, send }: { name: string; bri: number; send: (bri: number) => void }) {
  const [own, setOwn] = useState<number>();
  const sendNow = useRef(send);
  sendNow.current = send;
  const trailing = useRef<Trailing<number>>();
  trailing.current ??= new Trailing((v) => sendNow.current(v), 100);
  useEffect(() => () => trailing.current?.flush(), []); // Tafel geschlossen: der gezeigte Wert gilt
  useEffect(() => {
    if (own === undefined) return;
    const h = setTimeout(() => setOwn(undefined), OWN_VALUE_MS);
    return () => clearTimeout(h);
  }, [own]);
  const value = own ?? bri;
  return (
    <input className="slider" type="range" min={1} max={100} value={value} aria-label={`Helligkeit ${name}`} aria-valuetext={`${value} %`}
      style={{ "--lo": (value - 1) / 99 } as CSSProperties}
      onChange={(e) => { const v = Number(e.target.value); setOwn(v); trailing.current!.push(v); }} />
  );
}

/** Alle Häuser und Laternen mit Licht; auch ohne 3D-Ansicht vollständig bedienbar. */
export function LightList({ places, select, selected }: { places: Place[]; select: (objectId: string) => void; selected?: string }) {
  return (
    <ul className="light-list">
      {places.map((p) => (
        <li key={p.object.id}>
          <button type="button" id={`light-${p.object.id}`} className={p.object.id === selected ? "active" : ""} aria-expanded={p.object.id === selected} onClick={() => select(p.object.id)}>
            <i className={p.on && !p.problem ? "lit" : ""} aria-hidden="true" />
            <span>{placeName(p.object)}{p.problem && <small className="warn">{p.problem}</small>}</span>
            <em>{count(p)}</em>
          </button>
        </li>
      ))}
    </ul>
  );
}
