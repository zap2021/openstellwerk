import { MAX_CORNERS, MIN_CORNERS, outlineFault, roundCorner, type ZonePoint } from "@openstellwerk/protocol/zone-shape";

export { crosses, MAX_CORNERS } from "@openstellwerk/protocol/zone-shape";

/*
 * Geometrie der Kamerazonen in der Oberfläche; ob ein Umriss gültig ist, entscheidet packages/z21-protocol/src/zone-shape.ts. Ecken sind Anteile des Bildes von 0 bis 1 mit vier Nachkommastellen, wie der Server sie speichert.
 */
export type P = ZonePoint;
interface Size { width: number; height: number }
interface Rect extends Size { left: number; top: number }

/** Anteil von 0 bis 1, gerundet wie auf dem Server. */
export const part = (v: number) => roundCorner(Math.min(1, Math.max(0, v)));

/** Wo das Bild in seinem Kasten liegt, wenn es ganz hineinpassen soll (object-fit: contain). */
export function fitRect(box: Rect, picture: Size): Rect {
  const scale = Math.min(box.width / picture.width, box.height / picture.height);
  const width = picture.width * scale, height = picture.height * scale;
  return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
}

/** Punkt auf dem Bildschirm als Anteil des Bildes; `rect` ist das Bild selbst, ohne Rand. */
export const toRelative = (point: { x: number; y: number }, rect: Rect): P => [part((point.x - rect.left) / rect.width), part((point.y - rect.top) / rect.height)];

/** Nächster Punkt im Umkreis; alles in Bildschirmpixeln. */
export function hitPoint(points: P[], [x, y]: P, radius: number): number | undefined {
  let best: number | undefined, near = radius;
  points.forEach(([px, py], i) => { const d = Math.hypot(px - x, py - y); if (d <= near) { best = i; near = d; } });
  return best;
}

/** Neue Ecke hinter die gewählte, ohne Wahl ans Ende. */
export function insertAfter(points: P[], selected: number | undefined, p: P): { points: P[]; at: number } {
  const at = selected === undefined ? points.length : selected + 1;
  return { points: [...points.slice(0, at), p, ...points.slice(at)], at };
}

/** Warum sich dieser Umriss nicht speichern lässt; undefined, wenn er passt. */
export function shapeProblem(polygon: P[]): string | undefined {
  const n = polygon.length;
  if (n < MIN_CORNERS) return `Setze mindestens ${MIN_CORNERS} Ecken.`;
  if (n > MAX_CORNERS) return `Höchstens ${MAX_CORNERS} Ecken sind möglich.`;
  const fault = outlineFault(polygon);
  if (fault?.kind === "same") return `Ecke ${fault.at + 1} und ${((fault.at + 1) % n) + 1} liegen aufeinander. Verschiebe oder lösche eine davon.`;
  if (fault?.kind === "crosses") return "Der Umriss kreuzt oder berührt sich selbst. Verschiebe eine Ecke, bis sich keine Linien mehr treffen.";
  return fault && "Die Ecken liegen auf einer Linie. Ziehe eine davon weg.";
}

/* ---- Vergrößertes Bild im Rahmen: je Richtung einzeln, in Bildschirmpixeln ---- */

/** Rollstand, bei dem die Stelle `part` des Bildes im Rahmen an der Stelle `at` liegt. Ein schmaleres Bild steht in der Mitte. */
export const scrollFor = (part: number, size: number, frame: number, at: number) => (size <= frame ? 0 : part * size - at);

/** Rollt so weit wie nötig, damit `at` (vom Anfang des Bildes) mit etwas Abstand im Rahmen liegt. */
export const reveal = (at: number, scroll: number, frame: number, margin: number) => Math.min(Math.max(scroll, at + margin - frame), Math.max(0, at - margin));

/** Beschriftung, die in die Fläche passt: mit Namen, sonst nur der Zustand, sonst nichts. */
export const zoneLabel = (name: string, word: string, width: number, height: number) =>
  (height < 14 ? "" : [`${name}: ${word}`, word].find((text) => text.length * 7.5 <= width) ?? "");

/** Maus ohne gedrückte Taste: Eine Geste, die noch läuft, hat ihr Loslassen außerhalb des Bildes verpasst. */
export const mouseReleased = (e: { pointerType: string; buttons: number }) => e.pointerType === "mouse" && e.buttons === 0;

/**
 * Zwei-Finger-Zoom bei wechselnder Fingerzahl: Mit genau zwei Fingern (wieder) beginnt er neu mit Abstand, Zoom und Mitte von
 * jetzt; bei weniger endet er; bei mehr hält er still.
 */
export const pinchPhase = (before: number, after: number): "start" | "keep" | "end" => (after < 2 ? "end" : after === 2 && before !== 2 ? "start" : "keep");
