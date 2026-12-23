import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Light } from "@openstellwerk/scenery";
import { api, type LightState, type LightView } from "./api";
import { countText, isLit, kindName, LatestPatch, lightLabel, placeName, statusText, type Place } from "./light-data";
import { UiIcon } from "./ui-icon";

type Run = (p: Promise<unknown>) => Promise<void>;
const post = (url: string, body?: unknown) => api("POST", url, body);

/** So lange gilt nach dem letzten Ziehen der eigene Wert, danach wieder der des Servers. */
const OWN_VALUE_MS = 1500;

/** Je Raum, unabhängig von der Tafel: nach dem Schließen geht der letzte Wert noch raus, und auch wieder geöffnet bleibt es bei einer Anfrage. */
const senders = new Map<string, LatestPatch<Partial<LightState>>>();
function setLight(id: string, patch: Partial<LightState>, run: Run) {
  let sender = senders.get(id);
  if (!sender) senders.set(id, (sender = new LatestPatch()));
  sender.push(patch, (p) => run(post(`/api/lights/${encodeURIComponent(id)}`, p)));
}

/** Das ganze Haus an, oder aus, sobald dort irgendetwas an ist. */
export const switchPlace = ({ object, on }: Place) => post(`/api/scenery/objects/${encodeURIComponent(object.id)}/lights`, { on: !on });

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
          <p className="hint">{object.name ? `${kindName(object)} · ` : ""}{countText(place)}</p>
        </div>
        <button type="button" className="icon-button" aria-label="Schließen" title="Schließen" onClick={close}><UiIcon name="close" /></button>
      </div>
      <button type="button" className={`light-all${on ? " active" : ""}`}
        onClick={() => void run(switchPlace(place))}>{on ? "Alles ausschalten" : "Alles einschalten"}</button>
      <ul className="light-rooms">
        {lights.map(({ light, view }) => <Room key={light.id} light={light} view={view} run={run} />)}
      </ul>
    </aside>
  );
}

function Room({ light, view, run }: { light: Light; view: LightView; run: Run }) {
  const problem = statusText(view);
  const dimmable = !light.output || light.output.type === "wled"; // ein Schaltdecoder kennt nur an und aus
  return (
    <li className={`light-room${view.on ? " on" : ""}`}>
      <button type="button" className={view.on ? "active" : ""} aria-pressed={view.on} onClick={() => setLight(light.id, { on: !view.on }, run)}>
        <i className={isLit(view) ? "lit" : ""} style={{ "--glow": view.color ?? light.color } as CSSProperties} aria-hidden="true" />
        <span>{light.name}{problem && <small className={view.status === "none" ? "" : "warn"}>{problem}</small>}</span>
        <em>{lightLabel(view)}</em>
      </button>
      {dimmable && <Brightness name={light.name} bri={view.bri} send={(bri) => setLight(light.id, { bri, on: true }, run)} />}
    </li>
  );
}

/** Zeigt beim Ziehen sofort den Wert unter dem Finger; wer im dunklen Raum die Helligkeit stellt, will Licht sehen: Er geht dabei an. */
function Brightness({ name, bri, send }: { name: string; bri: number; send: (bri: number) => void }) {
  const [own, setOwn] = useState<number>();
  useEffect(() => {
    if (own === undefined) return;
    const h = setTimeout(() => setOwn(undefined), OWN_VALUE_MS);
    return () => clearTimeout(h);
  }, [own]);
  const value = own ?? bri;
  return (
    <div className="light-dim">
      <input className="slider" type="range" min={1} max={100} value={value} aria-label={`Helligkeit ${name}`} aria-valuetext={`${value} %`}
      style={{ "--lo": (value - 1) / 99 } as CSSProperties}
      onChange={(e) => { const v = Number(e.target.value); setOwn(v); send(v); }} />
      <span aria-hidden="true">{value} %</span>
    </div>
  );
}

/** Alle Häuser und Laternen mit Licht; auch ohne 3D-Ansicht vollständig bedienbar. */
export function LightList({ places, select, toggle, selected }: { places: Place[]; select: (objectId: string) => void; toggle: (objectId: string) => void; selected?: string }) {
  return (
    <ul className="light-list">
      {places.map((p) => (
        <li key={p.object.id}>
          <button type="button" id={`light-${p.object.id}`} className={p.object.id === selected ? "active" : ""} aria-expanded={p.object.id === selected} onClick={() => select(p.object.id)}>
            <i className={p.lit ? "lit" : ""} aria-hidden="true" />
            <span>{placeName(p.object)}{p.problem && <small className="warn">{p.problem}</small>}</span>
            <em>{countText(p)}</em>
          </button>
          <button type="button" className={`light-switch${p.on ? " active" : ""}`} role="switch" aria-checked={p.on > 0} aria-label={`${placeName(p.object)}: alles Licht`} title={p.on ? "Alles ausschalten" : "Alles einschalten"} onClick={() => toggle(p.object.id)}><UiIcon name="light" /></button>
        </li>
      ))}
    </ul>
  );
}
