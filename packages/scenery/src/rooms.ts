import type { Light, Output, RoomPart } from "./types.js";

export interface RoomSlot { floor: number; part: RoomPart }

/**
 * Verteilt die Räume eines Hauses von unten auf Etagen und Fensterhälften. Festgelegte Räume (floor gesetzt)
 * bleiben stehen, die übrigen füllen die Lücken; ein einzelner Raum auf einer leeren Etage bekommt die ganze Etage.
 * Sind mehr Räume als Hälften da, teilen sich Räume ein Fenster, damit keiner verloren geht.
 */
export function roomSlots(floors: number, rooms: Pick<Light, "floor" | "part">[]): RoomSlot[] {
  const n = Math.max(1, Math.floor(floors) || 1);
  const left = new Array<boolean>(n).fill(false);
  const right = new Array<boolean>(n).fill(false);
  const out: (RoomSlot | undefined)[] = rooms.map((r) => {
    if (r.floor === undefined) return undefined;
    const part = r.part ?? "all";
    if (r.floor >= 0 && r.floor < n) {
      if (part !== "right") left[r.floor] = true;
      if (part !== "left") right[r.floor] = true;
    }
    return { floor: r.floor, part };
  });
  let remaining = out.filter((s) => !s).length;
  let overflow = 0;
  return out.map((s) => {
    if (s) return s;
    const f = left.findIndex((l, i) => !l || !right[i]);
    remaining--;
    if (f < 0) {
      const k = overflow++ % (2 * n);
      return { floor: Math.floor(k / 2), part: k % 2 ? "right" : "left" };
    }
    if (!left[f] && !right[f]) {
      if (remaining === 0) { left[f] = right[f] = true; return { floor: f, part: "all" }; }
      left[f] = true;
      return { floor: f, part: "left" };
    }
    if (!left[f]) { left[f] = true; return { floor: f, part: "left" }; }
    right[f] = true;
    return { floor: f, part: "right" };
  });
}

/** Erste LED, die in den Bereichen eines Raums mehr als einmal steht. */
export function repeatedLed(leds: [number, number][]): number | undefined {
  let end = -1;
  for (const [a, b] of [...leds].sort((x, y) => x[0] - y[0])) {
    if (a <= end) return a;
    end = b;
  }
  return undefined;
}

/** Schlüssel für Ausgänge, die nur einmal vergeben werden dürfen; WLED-Bereiche prüft die Validierung einzeln. */
export function outputKey(o: Output): string | undefined {
  if (o.type === "turnout") return `turnout:${o.address}`;
  if (o.type === "ext") return `ext:${o.address}`;
  return undefined;
}
