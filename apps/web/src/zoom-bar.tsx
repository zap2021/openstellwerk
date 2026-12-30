import { UiIcon } from "./ui-icon";

/** Nächste Stufe über (1) oder unter (-1) dem gezeigten Faktor; undefined am Rand. */
export const zoomStep = (steps: number[], shown: number, d: 1 | -1): number | undefined =>
  d > 0 ? steps.find((z) => z > shown * 1.02) : [...steps].reverse().find((z) => z < shown * 0.98);

/** Einpassen, −, Prozent, + über einer Fläche. */
export function ZoomBar({ steps, shown, set, fit, fitting, what }: { steps: number[]; shown: number; set: (zoom: number) => void; fit: () => void; fitting: boolean; /** z. B. „Gleisbild“ */ what: string }) {
  const less = zoomStep(steps, shown, -1), more = zoomStep(steps, shown, 1);
  return (
    <div className="zoombar" role="group" aria-label="Zoom" data-use="zoom">
      <button type="button" className={`icon-button${fitting ? " active" : ""}`} aria-label={`${what} einpassen`} title={`${what} einpassen`} aria-pressed={fitting} onClick={fit}><UiIcon name="fit" /></button>
      <button type="button" className="icon-button" aria-label="Verkleinern" title="Verkleinern" disabled={less === undefined} onClick={() => set(less!)}>−</button>
      <span>{Math.round(shown * 100)} %</span>
      <button type="button" className="icon-button" aria-label="Vergrößern" title="Vergrößern" disabled={more === undefined} onClick={() => set(more!)}>+</button>
    </div>
  );
}
