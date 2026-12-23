import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { EMPTY_SCENERY, validateScenery, type Scenery } from "@openstellwerk/scenery";
import { JsonFile } from "./json-file.js";

/*
 * Plan der Anlage (Häuser, Gleise, Lichter): eine Datei, ein Stand (`rev`). Wer mit altem Stand speichert, wird abgewiesen
 * und behält seinen Entwurf im Browser. Der Stand geht über station.addExtra an alle Browser, die den Plan dann neu laden.
 */

/** Beispielplan, relativ zu dieser Datei (repo/docs). */
const EXAMPLE = new URL("../../../docs/beispiel-licht.json", import.meta.url);

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export class SceneryStore {
  private scenery: Scenery = structuredClone(EMPTY_SCENERY);
  private store: JsonFile<Scenery>;
  private listeners: ((s: Scenery) => void)[] = [];
  /** Zusätzliche Prüfung nach der Validierung (wirft bei Ablehnung); Lichttreiber lehnen darüber belegte Adressen ab. */
  check: (next: Scenery, before: Scenery) => void = () => {};

  constructor(file?: string, private changed: () => void = () => {}) {
    this.store = new JsonFile(file);
    const raw = this.store.read();
    if (raw !== undefined) {
      try { this.scenery = validateScenery(raw); } catch (e) { console.error("scenery.json ignoriert:", (e as Error).message); this.store.markDamaged(); }
    }
    // Nicht wieder bei 0 zählen: Sonst passte ein alter Entwurf im Browser zufällig zum Stand nach der Wiederherstellung.
    if (this.store.damaged) this.scenery.rev = Date.now();
  }

  get(): Scenery { return this.scenery; }

  onSaved(f: (s: Scenery) => void): void { this.listeners.push(f); }

  save(input: unknown): Scenery {
    let next: Scenery;
    try { next = validateScenery(input); } catch (e) { throw httpError(400, (e as Error).message); }
    if (next.rev !== this.scenery.rev) throw httpError(409, "Der Plan wurde inzwischen geändert. Bitte neu laden; dein Entwurf bleibt so lange offen.");
    this.check(next, this.scenery);
    return this.apply({ ...next, rev: this.scenery.rev + 1 });
  }

  /** Wiederherstellen: ohne Stand-Vergleich und ohne `check`; die Sicherung ist schon geprüft. */
  replaceAll(s: Scenery): void { this.apply({ ...s, rev: this.scenery.rev + 1 }); }

  private apply(next: Scenery): Scenery {
    this.scenery = next;
    this.store.write(() => this.scenery);
    for (const f of this.listeners) { try { f(next); } catch (e) { console.error("Plan: Zuhörer fehlgeschlagen:", (e as Error).message); } }
    this.changed();
    return next;
  }
}

export function registerSceneryRoutes(app: FastifyInstance, store: SceneryStore): void {
  app.get("/api/scenery", async () => store.get());
  // Nur lesen: Übernommen wird er im Editor, gespeichert wie jeder andere Entwurf
  app.get("/api/scenery/example", async (): Promise<Scenery> => {
    try { return validateScenery(JSON.parse(readFileSync(EXAMPLE, "utf8"))); } catch (e) { throw httpError(500, `Der Beispielplan lässt sich nicht lesen: ${(e as Error).message}`); }
  });
  app.put<{ Body: unknown }>("/api/scenery", { bodyLimit: 4 * 1024 * 1024 }, async (req) => store.save(req.body));
}
