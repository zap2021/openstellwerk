/*
 * Geometrie der Kamerazonen. Ecken sind Anteile des Bildes von 0 bis 1 mit vier Nachkommastellen, wie der Server sie speichert.
 */
export type P = [number, number];
interface Size { width: number; height: number }
interface Rect extends Size { left: number; top: number }

export const MIN_CORNERS = 3, MAX_CORNERS = 20;
const SCALE = 10_000;
/** Anteil von 0 bis 1, gerundet wie auf dem Server. */
export const part = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * SCALE) / SCALE;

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

/* Gleiche Regel wie parsePolygon in apps/server/src/zones.ts, ebenfalls in ganzen Zahlen; der Test vergleicht beide. */
const whole = (polygon: P[]) => polygon.map(([x, y]): P => [Math.round(x * SCALE), Math.round(y * SCALE)]);
const cross = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const between = (a: P, b: P, p: P) => Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
function touch(a: P, b: P, c: P, d: P): boolean {
  const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return (d1 === 0 && between(a, b, c)) || (d2 === 0 && between(a, b, d)) || (d3 === 0 && between(c, d, a)) || (d4 === 0 && between(c, d, b));
}

/** Kreuzt oder berührt sich der Umriss selbst? */
export function crosses(polygon: P[]): boolean {
  const q = whole(polygon), n = q.length;
  if (n < MIN_CORNERS) return false;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = q[i]!, b = q[(i + 1) % n]!, c = q[j]!, d = q[(j + 1) % n]!;
      if (j === i + 1 || (i === 0 && j === n - 1)) {
        // Nachbarkanten teilen eine Ecke; schlimm ist nur, wenn die eine auf der anderen zurückläuft
        const [o, p, r] = j === i + 1 ? [a, b, d] : [b, a, c];
        if (cross(o, p, r) === 0 && (p[0] - o[0]) * (r[0] - p[0]) + (p[1] - o[1]) * (r[1] - p[1]) < 0) return true;
      } else if (touch(a, b, c, d)) return true;
    }
  }
  return false;
}

/** Warum sich dieser Umriss nicht speichern lässt; undefined, wenn er passt. */
export function shapeProblem(polygon: P[]): string | undefined {
  const n = polygon.length, q = whole(polygon);
  if (n < MIN_CORNERS) return `Setze mindestens ${MIN_CORNERS} Ecken.`;
  if (n > MAX_CORNERS) return `Höchstens ${MAX_CORNERS} Ecken sind möglich.`;
  const same = q.findIndex((a, i) => a.join() === q[(i + 1) % n]!.join());
  if (same >= 0) return `Ecke ${same + 1} und ${((same + 1) % n) + 1} liegen aufeinander. Verschiebe oder lösche eine davon.`;
  if (crosses(polygon)) return "Der Umriss kreuzt oder berührt sich selbst. Verschiebe eine Ecke, bis sich keine Linien mehr treffen.";
  if (q.reduce((sum, a, i) => { const b = q[(i + 1) % n]!; return sum + a[0] * b[1] - b[0] * a[1]; }, 0) === 0) return "Die Ecken liegen auf einer Linie. Ziehe eine davon weg.";
  return undefined;
}
