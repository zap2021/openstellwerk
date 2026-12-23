import { Color, MeshStandardMaterial } from "three";
import type { LightView } from "../api";

export type Look = "mini" | "pult";
export type Role = "board" | "grass" | "hill" | "street" | "ballast" | "rail" | "wall" | "wall3" | "roof" | "roof2" | "trunk" | "tree" | "pole";

export const COLORS: Record<Look, Record<Role | "glass" | "lost", string>> = {
  mini: { board: "#7d6a55", grass: "#7fa564", hill: "#6f9857", street: "#8c8f93", ballast: "#8a7f73", rail: "#4b4038", wall: "#e9dcc3", wall3: "#b9c6cc", roof: "#a4503a", roof2: "#5d646c", trunk: "#6b4d35", tree: "#4f7f45", pole: "#3b4248", glass: "#5a6a75", lost: "#a3a3a3" },
  pult: { board: "#1d2d3b", grass: "#162330", hill: "#1b2b39", street: "#223443", ballast: "#c4d0da", rail: "#c4d0da", wall: "#25384a", wall3: "#25384a", roof: "#2f465a", roof2: "#2f465a", trunk: "#22405a", tree: "#1f3a3c", pole: "#8fa1b0", glass: "#0d151c", lost: "#6d7780" },
};
/** Lichtfarbe ohne eigene Angabe. */
export const WARM = "#ffc46b";

/** Farben der Bauteile: ein Material je Rolle, eigene Wandfarben kommen dazu. Der Stelltisch kennt keine eigenen Farben. */
export class Palette {
  private items = new Map<string, { material: MeshStandardMaterial; role: Role; own?: string }>();

  material(role: Role, own?: string): MeshStandardMaterial {
    const key = `${role} ${own ?? ""}`;
    let item = this.items.get(key);
    if (!item) {
      item = { material: new MeshStandardMaterial({ roughness: 0.95, flatShading: true, color: own ?? COLORS.mini[role] }), role, own };
      this.items.set(key, item);
    }
    return item.material;
  }

  apply(look: Look): void {
    for (const { material, role, own } of this.items.values()) material.color.set(look === "mini" && own ? own : COLORS[look][role]);
  }
}

/** Fahrplanzeit in Minuten seit Mitternacht → 0 dunkel .. 1 hell. */
export function daylightAt(minutes: number): number {
  const h = minutes / 60;
  if (h < 5.5 || h >= 20.5) return 0;
  if (h < 7.5) return (h - 5.5) / 2;
  return h < 17.5 ? 1 : (20.5 - h) / 3;
}

export type PaneLight = { color: string; bri: number } | "off" | "lost";

/**
 * Was ein Fenster zeigt, das zu diesen Räumen gehört: Es leuchtet, sobald einer leuchtet. Ohne Anschluss ist das Vorschau;
 * ein gestörtes Gerät leuchtet nie, auch wenn der Raum an sein soll.
 */
export function paneLight(views: LightView[]): PaneLight {
  const lit = views.filter((v) => v.on && (v.status === "ok" || v.status === "none"));
  if (lit.length) return { color: lit[0]!.color ?? WARM, bri: Math.max(...lit.map((v) => v.bri)) };
  return views.some(isLost) ? "lost" : "off";
}

export const isLost = (v: LightView) => v.status !== "ok" && v.status !== "none" && v.status !== "pending";

const lamp = new Color();
export function paneColor(target: Color, look: Look, dark: number, light: PaneLight): Color {
  if (light === "lost") return target.set(COLORS[look].lost).multiplyScalar(1 - dark * 0.6);
  target.set(COLORS[look].glass).multiplyScalar(1 - dark * 0.75);
  // Am Tag satter und dunkler als die Lampe: Helles Gelb ginge auf heller Wand unter
  return light === "off" ? target : target.lerp(lamp.set(light.color).offsetHSL(0, 0, look === "pult" ? 0 : -0.16 * (1 - dark)), 0.35 + (0.65 * light.bri) / 100);
}

/** Lichtschein um Fenster und Laternen: am Tag schwächer, damit er die Farben nicht überstrahlt. */
export const glowOpacity = (look: Look, dark: number, bri: number) => (bri / 100) * (look === "pult" ? 0.9 : 0.3 + 0.7 * dark);

/** Himmel und Sonne. `flat`: von oben oder mit ausgeblendeter Ebene bleibt es heller, sonst ist nichts zu erkennen. */
export function atmosphere(look: Look, dark: number, flat: boolean) {
  const d = look === "pult" ? 0.35 : Math.min(dark, flat ? 0.6 : 0.72); // auch nachts muss man das dunkle Haus finden, das man einschalten will
  const mix = (a: string, b: string, t: number) => new Color(a).lerp(new Color(b), t);
  return {
    background: look === "pult" ? new Color("#0d151c") : mix("#c9d9e4", "#101c2e", Math.min(1, d * 1.35)),
    sky: mix("#ffffff", "#7f9bd0", d), ground: mix("#8a8f86", "#1a2438", d), skyIntensity: 1.5 - 1.2 * d,
    sun: mix("#fff4e2", "#8fb0ff", d), sunIntensity: 2.3 - 2 * d,
  };
}
