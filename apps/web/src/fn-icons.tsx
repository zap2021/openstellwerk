/**
 * Piktogramme für Lokfunktionen (#37). Jede Funktion einer Lok kann eines davon bekommen (Einstellungen der Lok);
 * ohne eigene Wahl schlägt `guessFnIcon` anhand des Funktionsnamens eines vor. Alle Symbole liegen im 24er-Raster
 * und werden wie die übrigen Piktogramme der Oberfläche als Strichzeichnung gezeichnet.
 */
const P = {
  headlight: ["Frontlicht", "M11 6v12a6 6 0 0 0 0-12ZM3 8l4 1.2M3 12h4M3 16l4-1.2"],
  bulb: ["Innenlicht", "M9 18h6m-5 3h4M12 3a6 6 0 0 0-3.5 10.9c.4.4.5.8.5 1.1v1h6v-1c0-.3.1-.7.5-1.1A6 6 0 0 0 12 3Z"],
  taillight: ["Schlusslicht", "M12 12m-3 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0M12 4v2m0 12v2M4 12h2m12 0h2"],
  horn: ["Horn", "M3 9h3l9-4v14l-9-4H3ZM6 15l1 5h3l-1-5M18 9a4 4 0 0 1 0 6"],
  whistle: ["Pfeife", "M4 9h9a5 5 0 1 1-5 5H4ZM14 14h.01"],
  bell: ["Glocke", "M6 17h12l-1.5-2V10a4.5 4.5 0 0 0-9 0v5ZM10 20h4"],
  mic: ["Durchsage / Funk", "M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6"],
  volume: ["Lautstärke", "M4 10v4h4l5 4V6L8 10ZM16 9a4 4 0 0 1 0 6m2.5-9a8 8 0 0 1 0 12"],
  mute: ["Ton aus", "M4 10v4h4l5 4V6L8 10ZM16 10l5 4m0-4-5 4"],
  engine: ["Motor / Fahrgeräusch", "M5 9h3V7h6v2h3l2 2v6H5v-3H3v-3h2ZM2 11v4"],
  shunt: ["Rangieren / Richtung", "M4 8h13l-3-3m3 3-3 3M20 16H7l3-3m-3 3 3 3"],
  coupler: ["Kuppeln", "M9 8H7a4 4 0 0 0 0 8h2m6-8h2a4 4 0 0 1 0 8h-2M8 12h8"],
  door: ["Tür", "M7 3h10v18H7ZM14 12h.01M3 21h18"],
  window: ["Fenster", "M5 4h14v16H5ZM5 12h14M12 4v8"],
  cab: ["Führerstand", "M4 20v-8l3-6h10l3 6v8ZM4 12h16M8 16h.01M16 16h.01"],
  fan: ["Lüfter", "M12 12m-1.5 0a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M12 10.5C12 6 14 3.5 16.5 5c2 1.5.5 4.5-3 5.5M13.5 12C18 12 20.5 14 19 16.5c-1.5 2-4.5.5-5.5-3M12 13.5C12 18 10 20.5 7.5 19c-2-1.5-.5-4.5 3-5.5M10.5 12C6 12 3.5 10 5 7.5c1.5-2 4.5-.5 5.5 3"],
  brake: ["Bremse", "M12 12m-4 0a4 4 0 1 0 8 0 4 4 0 1 0-8 0M5 7a8 8 0 0 0 0 10M19 7a8 8 0 0 1 0 10"],
  handbrake: ["Handbremse", "M12 12m-9 0a9 9 0 1 0 18 0 9 9 0 1 0-18 0M10 16V8h3a2.5 2.5 0 0 1 0 5h-3"],
  alarm: ["Notbremse", "M12 4 2.5 20h19ZM12 10v4m0 3h.01"],
  sand: ["Sanden", "M3 20h18l-6-8H9ZM12 3v2m0 3v1"],
  flame: ["Heizung", "M12 3c1 4 5 6 5 11a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-4-1-6 1-10Z"],
  smoke: ["Rauch", "M7 20c0-3 3-3 3-6s-3-3-3-6M13 20c0-3 3-3 3-6s-3-3-3-6M4 20h16"],
  steam: ["Dampf / Druckluft", "M7 18a4 4 0 0 1-.5-8 5.5 5.5 0 0 1 10.6 1A3.5 3.5 0 0 1 17 18Z"],
  drop: ["Wasser", "M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11Z"],
  coal: ["Kohle", "M3 19l2-5h5l2 5ZM12 19l2-5h5l2 5ZM7 14l2-5h5l1.5 5"],
  pump: ["Pumpe / Kompressor", "M3 12h5m8 0h5M8 7h8v10H8ZM12 9.5l-2 2.5h4l-2 2.5"],
  wiper: ["Scheibenwischer", "M3 17a12 12 0 0 1 18 0M12 19 17 8"],
  pantograph: ["Stromabnehmer", "M5 20h14M8 20l5-8M13 12 9 6M6 6h10"],
  generator: ["Generator", "M12 12m-9 0a9 9 0 1 0 18 0 9 9 0 1 0-18 0M13 6l-4 7h6l-4 7"],
  curve: ["Kurvenquietschen", "M5 20C5 11 11 5 20 5M10 20c0-5 4-9 10-9M2 11l3 1m-2 4 3-.5"],
  rails: ["Schienenstöße", "M2 9h8m4 0h8M2 15h8m4 0h8M12 5v14"],
  tunnel: ["Tunnel / Soundfader", "M4 20V11a8 8 0 0 1 16 0v9M9 20v-6a3 3 0 0 1 6 0v6"],
  display: ["Zugzielanzeiger", "M3 6h18v9H3ZM8 19h8M12 15v4M6 10h4m2 0h6"],
  push: ["Lok schiebt", "M4 8v8M8 12h12l-4-4m4 4-4 4"],
  pull: ["Lok zieht", "M20 8v8M16 12H4l4-4m-4 4 4 4"],
  hand: ["Totmannschalter", "M7 12V7a1.5 1.5 0 0 1 3 0v4m0-5a1.5 1.5 0 0 1 3 0v5m0-4a1.5 1.5 0 0 1 3 0v6c0 4-2 7-6 7s-6-2-7-6l-1-3a1.5 1.5 0 0 1 3-.5Z"],
} as const;

export type FnIconId = keyof typeof P;
export const FN_ICON_IDS = Object.keys(P) as FnIconId[];
export const isFnIcon = (id: unknown): id is FnIconId => typeof id === "string" && id in P;
export const fnIconLabel = (id: FnIconId) => P[id][0];

/** Erste passende Regel gewinnt: Spezielles steht vor Allgemeinem (z. B. „Bremswiderstandslüfter“ vor „Bremse“). */
const RULES: [RegExp, FnIconId][] = [
  [/schlusslicht/, "taillight"],
  [/führerstandslicht|innenbeleuchtung|maschinenraumlicht/, "bulb"],
  [/pfiff|pfeife|lokführergruß/, "whistle"],
  [/druckluftpfeife|horn/, "horn"],
  [/rangier|richtungswender/, "shunt"],
  [/fernlicht|spitzenlicht|spitzensignal|^licht/, "headlight"],
  [/glocke/, "bell"],
  [/durchsage|funk/, "mic"],
  [/kuppeln/, "coupler"],
  [/tür/, "door"],
  [/fenster/, "window"],
  [/führerstand/, "cab"],
  [/lüfter|bläser/, "fan"],
  [/notbremse|schnellbremsung/, "alarm"],
  [/handbremse/, "handbrake"],
  [/bremse|bremsgeräusch|bremsenquietschen|abv/, "brake"],
  [/sand/, "sand"],
  [/heiz|vorwärm/, "flame"],
  [/rauch/, "smoke"],
  [/ablassen|sicherheitsventil|abschlammen|entwässern/, "steam"],
  [/pump|kompressor|injektor/, "pump"],
  [/wasser/, "drop"],
  [/kohle|kipprost/, "coal"],
  [/scheibenwischer/, "wiper"],
  [/stromabnehmer/, "pantograph"],
  [/generator|lichtmaschine/, "generator"],
  [/kurvenquietschen/, "curve"],
  [/schienenstöße/, "rails"],
  [/soundfader/, "tunnel"],
  [/zugzielanzeiger/, "display"],
  [/schiebt/, "push"],
  [/zieht/, "pull"],
  [/ton aus|lautlos/, "mute"],
  [/lautstärke/, "volume"],
  [/totmann/, "hand"],
  [/motor|fahrgeräusch|betriebsgeräusch|diesel|leerlauf/, "engine"],
];

/** Vorschlag für ein Symbol anhand des Funktionsnamens; ohne Treffer `undefined` (dann zeigt die Taste Nummer und Name). */
export function guessFnIcon(name: string | undefined): FnIconId | undefined {
  const n = (name ?? "").trim().toLowerCase();
  if (!n) return undefined;
  return RULES.find(([re]) => re.test(n))?.[1];
}

/** Welches Symbol eine Funktion zeigt: die eigene Wahl, sonst der Vorschlag; „none“ schaltet das Symbol aus. */
export function fnIconFor(chosen: string | undefined, name: string | undefined): FnIconId | undefined {
  if (chosen === "none") return undefined;
  return isFnIcon(chosen) ? chosen : guessFnIcon(name);
}

export function FnIcon({ id, size = 22 }: { id: FnIconId; size?: number }) {
  return (
    <svg className="fn-icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
      strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={P[id][1]} />
    </svg>
  );
}
