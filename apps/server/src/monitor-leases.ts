/*
 * Diagnose-Abos (RailCom, LocoNet …) je Browserseite: Schließt jemand seine Diagnoseseite, darf das die eines anderen nicht
 * abschalten. Ein Abo ohne Seite („dauerhaft“) gilt, bis es jemand ausdrücklich abschaltet.
 */
const PERMANENT = "";

export class MonitorLeases<K extends string> {
  private held = new Map<K, Set<string>>();
  private leaving = new Map<string, NodeJS.Timeout>();

  /** @param changed wird mit den Abos aufgerufen, deren Zustand sich geändert hat; @param graceMs so lange darf eine Seite wegbleiben (WLAN, Neuladen) */
  constructor(private changed: (patch: Partial<Record<K, boolean>>) => void, private graceMs = 60_000) {}

  /** Ohne `client`: ein = dauerhaft, aus = für alle aus. Mit `client`: nur das Abo dieser Seite. */
  set(kind: K, on: boolean, client?: string) {
    const set = this.held.get(kind) ?? new Set<string>();
    if (on) set.add(client ?? PERMANENT);
    else if (client) set.delete(client);
    else set.clear();
    this.held.set(kind, set);
    this.changed({ [kind]: set.size > 0 } as Partial<Record<K, boolean>>);
  }

  /** Alles, was gerade gebraucht wird, z. B. nach einem neuen Verbinden mit der Zentrale. */
  current(): Partial<Record<K, boolean>> {
    return Object.fromEntries([...this.held].filter(([, s]) => s.size > 0).map(([k]) => [k, true])) as Partial<Record<K, boolean>>;
  }

  back(client: string) { clearTimeout(this.leaving.get(client)); this.leaving.delete(client); }

  gone(client: string) {
    this.back(client);
    const h = setTimeout(() => {
      this.leaving.delete(client);
      for (const [kind, set] of this.held) if (set.has(client)) this.set(kind, false, client);
    }, this.graceMs);
    h.unref?.();
    this.leaving.set(client, h);
  }
}
