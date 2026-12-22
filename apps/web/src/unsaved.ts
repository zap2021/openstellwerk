import { useEffect, useRef } from "react";
import { api } from "./api";
import { sure } from "./confirm";

/*
 * Ungespeicherte Änderungen (Gleisbild, Regeln, Automatismen): Wer die Seite wechselt, wird gefragt; wer speichert, was inzwischen
 * jemand anderes geändert hat, ebenfalls.
 */
/** Wert: was beim bestätigten Verwerfen noch zu tun ist. */
const open = new Map<symbol, () => void>();

export const hasUnsaved = () => open.size > 0;

/** Vor dem Verlassen: true, wenn nichts offen ist oder der Bediener das Verwerfen bestätigt. */
export async function mayLeave(): Promise<boolean> {
  if (!open.size) return true;
  if (!await sure("Es gibt ungespeicherte Änderungen. Seite verlassen und Änderungen verwerfen?")) return false;
  for (const discard of open.values()) discard();
  open.clear();
  return true;
}

/** Meldet ungespeicherte Änderungen an, solange `dirty` gilt und die Ansicht offen ist. `discard` läuft, wenn der Bediener sie verwirft. */
export function useUnsaved(dirty: boolean, discard?: () => void) {
  const latest = useRef(discard);
  latest.current = discard;
  useEffect(() => {
    if (!dirty) return;
    const key = Symbol();
    open.set(key, () => latest.current?.());
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", ask);
    return () => { open.delete(key); window.removeEventListener("beforeunload", ask); };
  }, [dirty]);
}

/**
 * Speichert eine ganze Liste oder ein ganzes Gleisbild. Hat sich der Stand auf dem Server seit dem Laden (`base`) geändert,
 * entscheidet der Bediener, ob er ihn überschreibt. undefined: nicht gespeichert.
 */
export async function saveOver<T>(url: string, base: unknown, draft: unknown, what: string, strip: (v: T) => unknown = (v) => v): Promise<T | undefined> {
  const now = strip(await api<T>("GET", url));
  if (JSON.stringify(now) !== JSON.stringify(base) && JSON.stringify(now) !== JSON.stringify(draft)
    && !await sure(`${what} wurde inzwischen auf einem anderen Gerät geändert. Mit deinem Stand überschreiben? Die anderen Änderungen gehen dann verloren.`)) return undefined;
  return api<T>("PUT", url, draft);
}
