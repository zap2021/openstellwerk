/** Maße in cm, Ursprung hinten links, x nach rechts, y nach vorn, z nach oben; `rot` in Grad im Uhrzeigersinn von oben. */
export type Point = [x: number, y: number];

export interface Level { id: string; name: string; z: number }
/** `z` ist die Höhe über der Ebene. */
export interface Terrain { id: string; levelId: string; points: Point[]; z: number; height: number }
export interface Track { id: string; levelId: string; points: Point[]; closed: boolean }

export type ObjectKind = "house" | "church" | "hall" | "lampGroup" | "tree" | "platform" | "street";

/** `z` ist die Höhe über der Ebene, `points` (Laternen, Bäume) liegen relativ zu `x, y`. */
export interface SceneryObject {
  id: string; levelId: string; kind: ObjectKind; name?: string;
  x: number; y: number; z: number; rot: number; w: number; d: number;
  floors?: number; roof?: string; color?: string; points?: Point[];
}

export type Output =
  | { type: "wled"; deviceId: string; leds: [number, number][] }
  | { type: "turnout"; address: number; invert?: boolean }
  | { type: "ext"; address: number; on: number; off: number };

export type RoomPart = "left" | "right" | "all";

export interface Light { id: string; objectId: string; name: string; output?: Output; color?: string; floor?: number; part?: RoomPart }

export interface Scenery {
  rev: number;
  board: { w: number; d: number };
  levels: Level[];
  terrain: Terrain[];
  tracks: Track[];
  objects: SceneryObject[];
  lights: Light[];
}

export const EMPTY_SCENERY: Scenery = {
  rev: 0,
  board: { w: 300, d: 150 },
  levels: [{ id: "oben", name: "Obere Ebene", z: 0 }],
  terrain: [],
  tracks: [],
  objects: [],
  lights: [],
};

export const LIGHT_KINDS: readonly ObjectKind[] = ["house", "church", "hall", "lampGroup"];
export const OBJECT_KINDS: readonly ObjectKind[] = ["house", "church", "hall", "lampGroup", "tree", "platform", "street"];
export const LIMITS = { objects: 500, lights: 1000, devices: 16, board: 2000, /** je Raum */ ledRanges: 64, /** DCCext; 2044 mit dem Wert 0 wäre der Nothalt für alle Zubehördecoder (RCN-213) */ extAddress: 2043 } as const;
