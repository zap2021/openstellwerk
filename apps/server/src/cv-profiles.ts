import { JsonFile } from "./json-file.js";

/*
 * Gesicherte CV-Werte je Lok: Regeln, welche CVs gelesen und geschrieben werden dürfen, und die Ablage dazu.
 * Der Stand bleibt erhalten, wenn die Lok aus der Liste entfernt wird.
 */

export interface CvProfile { values: Record<number, number>; savedAt: number }

/** Alles, was die Adresse der Lok bestimmt; wird nur auf ausdrücklichen Wunsch geschrieben. */
const ADDRESS_CVS = [1, 17, 18, 19, 29];
export const KEEP_WITH_ADDRESS = [19, 29];
/** Version, Hersteller (Schreiben löst einen Reset aus), Decodersperre, Seitenwahl */
const NEVER_WRITE = new Set([7, 8, 15, 16, 31, 32]);
const MAX_CVS = 300;

const fail = (m: string): never => { throw Object.assign(new Error(m), { statusCode: 400 }); };

function checkCv(cv: unknown): number {
  if (typeof cv !== "number" || !Number.isInteger(cv) || cv < 1 || cv > 1024) return fail("CV-Nummern liegen zwischen 1 und 1024");
  if (cv > 256 && cv <= 512) return fail("CV 257 bis 512 gehen hier nicht: Ihr Inhalt hängt von der Seitenwahl in CV 31 und 32 ab");
  return cv;
}

export function cleanCvList(input: unknown): number[] {
  if (!Array.isArray(input) || !input.length) return fail("Keine CVs ausgewählt");
  const out = [...new Set(input.map(checkCv))].sort((a, b) => a - b);
  return out.length > MAX_CVS ? fail(`Höchstens ${MAX_CVS} CVs auf einmal`) : out;
}

export function cleanCvValues(input: unknown): Record<number, number> {
  if (!input || typeof input !== "object" || Array.isArray(input) || !Object.keys(input).length) return fail("Keine CV-Werte angegeben");
  const out: Record<number, number> = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 255) return fail(`CV ${k}: Werte liegen zwischen 0 und 255`);
    out[checkCv(Number(k))] = v;
  }
  return out;
}

/** Was zu schreiben ist: ausgewählte, gesicherte Werte, die vom Decoder abweichen. Die Adresse kommt zuletzt, CV 29 ganz am Ende. */
export function writePlan(saved: Record<number, number>, current: Record<number, number>, chosen: number[], withAddress: boolean): { cv: number; value: number }[] {
  const differs = (cv: number) => saved[cv] !== undefined && current[cv] !== undefined && saved[cv] !== current[cv];
  const wanted = chosen.filter((cv) => !NEVER_WRITE.has(cv) && differs(cv));
  const plain = wanted.filter((cv) => !ADDRESS_CVS.includes(cv)).sort((a, b) => a - b);
  const address = withAddress ? ADDRESS_CVS.filter((cv) => wanted.includes(cv)) : [];
  // Ein Decoder darf beim Schreiben der Adresse CV 19 und 29 selbst ändern: Was nicht zurückgespielt werden soll, bekommt danach seinen bisherigen Wert wieder
  const kept = address.length ? KEEP_WITH_ADDRESS.filter((cv) => current[cv] !== undefined && !address.includes(cv)) : [];
  return [...plain, ...[...address, ...kept].sort((a, b) => a - b)].map((cv) => ({ cv, value: kept.includes(cv) ? current[cv]! : saved[cv]! }));
}

/** Adresse, auf die ein Decoder mit diesen Werten hört; undefined, wenn dafür CVs fehlen. */
export function decoderAddress(v: Record<number, number>): number | undefined {
  if (v[29] === undefined) return undefined;
  if (!(v[29] & 0x20)) return v[1];
  return v[17] === undefined || v[18] === undefined ? undefined : ((v[17] & 0x3f) << 8) | v[18];
}

export class CvProfileStore {
  private map = new Map<number, CvProfile>();
  private store: JsonFile<Record<string, CvProfile>>;

  constructor(file?: string) {
    this.store = new JsonFile(file);
    const raw = this.store.read();
    if (raw === undefined) return;
    try { this.map = CvProfileStore.parseAll(raw); } catch (e) { console.error("cv-profiles.json ignoriert:", (e as Error).message); this.store.markDamaged(); }
  }

  get(address: number): CvProfile | undefined { return this.map.get(address); }
  all(): Record<string, CvProfile> { return Object.fromEntries([...this.map].map(([a, p]) => [String(a), p])); }

  static parseAll(raw: unknown): Map<number, CvProfile> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail("CV-Werte: ungültiger Aufbau");
    const out = new Map<number, CvProfile>();
    for (const [k, v] of Object.entries(raw)) {
      const address = Number(k);
      if (!Number.isInteger(address) || address < 1 || address > 9999) fail(`CV-Werte: Lokadresse ${k} ungültig`);
      const p = (v ?? {}) as Partial<CvProfile>;
      out.set(address, { values: cleanCvValues(p.values), savedAt: typeof p.savedAt === "number" && Number.isFinite(p.savedAt) ? p.savedAt : 0 });
    }
    return out;
  }

  /** Neue Werte übernehmen; früher gesicherte CVs, die diesmal nicht dabei sind, bleiben. */
  save(address: number, values: Record<number, number>): CvProfile {
    const next = { values: { ...this.map.get(address)?.values, ...values }, savedAt: Date.now() };
    this.map.set(address, next);
    this.persist();
    return next;
  }

  remove(address: number): boolean {
    const had = this.map.delete(address);
    if (had) this.persist();
    return had;
  }

  /** Für die Demo: Bis zum Aufruf der Rückgabe wird nichts gespeichert, danach gilt wieder der Stand von jetzt. */
  lend(): () => void {
    const resume = this.store.pause(), own = this.map;
    this.map = new Map(own);
    return () => { this.map = own; resume(); };
  }

  replaceAll(map: Map<number, CvProfile>) { this.map = new Map(map); this.persist(); }

  private persist() { this.store.write(() => this.all()); }
}
