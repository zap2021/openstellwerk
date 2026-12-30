/*
 * Fahrregler mit dem Finger: Wer ihn nur antippt oder beim Rollen der Seite streift, darf die Lok nicht verstellen.
 * Erst waagerechtes Ziehen gilt, und es verschiebt den Wert um den Weg des Fingers.
 */
export const dragStarts = (dx: number, dy: number) => Math.abs(dx) >= 8 && Math.abs(dx) > Math.abs(dy);

export const dragValue = (from: number, dx: number, width: number, min: number, max: number) =>
  width > 0 ? Math.max(min, Math.min(max, from + (dx / width) * (max - min))) : from;
