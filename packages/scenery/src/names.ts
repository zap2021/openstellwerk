import type { ObjectKind, SceneryObject } from "./types.js";

const KINDS: Record<ObjectKind, string> = { house: "Haus", church: "Kirche", hall: "Halle", lampGroup: "Laternen", tree: "Baum", platform: "Bahnsteig", street: "Straße" };

export const kindName = (o: SceneryObject): string => KINDS[o.kind];
export const placeName = (o: SceneryObject): string => o.name ?? kindName(o);
