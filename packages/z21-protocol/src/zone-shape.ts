/*
 * Umriss einer Kamerazone: Ecken als Anteile des Bildes von 0 bis 1. Server und Oberfläche prüfen hiermit dasselbe;
 * die Meldungen dazu formuliert jeder selbst.
 */
export type ZonePoint = [number, number];
export const MIN_CORNERS = 3, MAX_CORNERS = 20;

/** Vier Nachkommastellen; geprüft wird in ganzen Zahlen, damit es exakt bleibt. */
const SCALE = 10_000;
export const roundCorner = (v: number) => Math.round(v * SCALE) / SCALE;
const whole = (points: readonly ZonePoint[]) => points.map(([x, y]): ZonePoint => [Math.round(x * SCALE), Math.round(y * SCALE)]);

type P = ZonePoint;
const cross = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const onSegment = (a: P, b: P, p: P) => Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);

/** Haben die Strecken a-b und c-d einen gemeinsamen Punkt (auch Berühren oder Überdecken)? */
function touch(a: P, b: P, c: P, d: P): boolean {
  const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return (d1 === 0 && onSegment(a, b, c)) || (d2 === 0 && onSegment(a, b, d)) || (d3 === 0 && onSegment(c, d, a)) || (d4 === 0 && onSegment(c, d, b));
}

/** Kreuzt oder berührt sich der Umriss selbst? */
export function crosses(points: readonly ZonePoint[]): boolean {
  const q = whole(points), n = q.length;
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

/** Was an einem Umriss mit genügend Ecken nicht stimmt. `at`: Diese Ecke liegt auf der nächsten. */
export function outlineFault(points: readonly ZonePoint[]): { kind: "same"; at: number } | { kind: "crosses" | "flat" } | undefined {
  const q = whole(points), next = (i: number) => q[(i + 1) % q.length]!;
  const at = q.findIndex((a, i) => a[0] === next(i)[0] && a[1] === next(i)[1]);
  if (at >= 0) return { kind: "same", at };
  if (crosses(points)) return { kind: "crosses" };
  return q.reduce((sum, a, i) => sum + a[0] * next(i)[1] - next(i)[0] * a[1], 0) === 0 ? { kind: "flat" } : undefined;
}
