import type { FastifyInstance } from "fastify";
import { cleanCvList, cleanCvValues, writePlan, type CvProfileStore } from "./cv-profiles.js";

export type CvTrack = "prog" | "main";

export interface CvJobView {
  address: number;
  kind: "read" | "write";
  track: CvTrack;
  total: number;
  done: number;
  running: boolean;
  /** zuletzt gelesene bzw. bestätigt geschriebene Werte */
  values: Record<number, number>;
  failed: Record<number, string>;
  written: number[];
  error?: string;
}

export interface CvJobDeps {
  read(cv: number): Promise<number>;
  pomRead(address: number, cv: number): Promise<number>;
  /** liefert den Wert, den der Decoder bestätigt */
  write(cv: number, value: number): Promise<number>;
  /** Grund, warum gerade nicht programmiert werden darf; wird vor jeder CV gefragt */
  busy(track: CvTrack): string | undefined;
  store: CvProfileStore;
  changed?(): void;
  log?(address: number, text: string, ok: boolean): void;
}

const fail = (m: string, statusCode = 409): never => { throw Object.assign(new Error(m), { statusCode }); };
const NOBODY = "Keine Antwort vom Decoder. Steht die Lok auf dem richtigen Gleis?";
const MAX_SILENT = 3;

/** Beendet den Vorgang mit einem Text für die Oberfläche. */
class Abort extends Error {}

/**
 * Liest die CVs einer Lok oder spielt den gesicherten Stand zurück, eine CV nach der anderen.
 * Geschrieben wird nur auf dem Programmiergleis (dort bestätigt der Decoder jeden Wert) und nur, wenn der Hersteller passt.
 */
export class CvJob {
  private current?: CvJobView;
  /** Eine Anfrage ist noch unterwegs; ihre späte Antwort dürfte sonst ein neuer Vorgang für seine halten. */
  private waiting = false;

  constructor(private deps: CvJobDeps) {}

  view(): CvJobView | undefined { return this.current; }
  get active(): boolean { return this.current?.running === true || this.waiting; }

  startRead(address: number, track: CvTrack, input: unknown): CvJobView {
    const cvs = cleanCvList(input);
    return this.start({ address, kind: "read", track, total: cvs.length }, async (v) => {
      let silent = 0;
      for (const cv of cvs) {
        try { v.values[cv] = await this.ask(v, () => (track === "prog" ? this.deps.read(cv) : this.deps.pomRead(address, cv))); silent = 0; }
        catch (e) {
          if (!isSilent(e)) throw e;
          v.failed[cv] = "keine Antwort";
          if (++silent === MAX_SILENT) throw new Abort(NOBODY);
        }
        this.step(v);
      }
      const n = Object.keys(v.values).length;
      if (!n) throw new Abort(NOBODY);
      this.deps.log?.(address, `${n} CV-Werte gelesen`, true);
    });
  }

  startWrite(address: number, input: unknown, withAddress: boolean): CvJobView {
    const saved = this.deps.store.get(address)?.values ?? fail("Für diese Lok sind keine CV-Werte gesichert", 404);
    if (saved[8] === undefined) fail("CV 8 (Hersteller) ist nicht gesichert. Ohne sie lässt sich nicht prüfen, ob die richtige Lok auf dem Gleis steht.");
    const chosen = cleanCvList(input);
    // Alles lesen, was der Schreibplan vergleichen muss
    const toRead = chosen.filter((cv) => saved[cv] !== undefined && cv !== 8);
    return this.start({ address, kind: "write", track: "prog", total: 1 + toRead.length }, async (v) => {
      const maker = await this.ask(v, () => this.deps.read(8));
      if (maker !== saved[8]) throw new Abort(`Auf dem Programmiergleis steht wohl eine andere Lok: CV 8 (Hersteller) ist ${maker}, gesichert ist ${saved[8]}. Es wurde nichts geschrieben.`);
      v.values[8] = maker;
      this.step(v);
      for (const cv of toRead) { v.values[cv] = await this.ask(v, () => this.deps.read(cv)); this.step(v); }
      const plan = writePlan(saved, v.values, chosen, withAddress);
      v.total += plan.length;
      for (const [i, { cv, value }] of plan.entries()) {
        const rest = () => { const l = plan.slice(i + 1).map((p) => p.cv); return l.length ? ` Nicht mehr versucht: CV ${l.join(", ")}.` : ""; };
        v.failed[cv] = "Ergebnis ungewiss"; // gilt, falls der Vorgang endet, bevor der Decoder antwortet
        try {
          const got = await this.ask(v, () => this.deps.write(cv, value));
          if (got !== value) { v.values[cv] = got; v.failed[cv] = `Decoder meldet ${got} statt ${value}`; throw new Abort(`CV ${cv}: Decoder meldet ${got} statt ${value}.${rest()}`); }
        } catch (e) {
          if (!v.running) throw e;
          if (v.values[cv] === undefined || v.failed[cv] === "Ergebnis ungewiss") v.failed[cv] = textOf(e);
          throw e instanceof Abort && e.message.startsWith("CV ") ? e : new Abort(`CV ${cv} nicht bestätigt: ${textOf(e)}.${rest()}`);
        }
        delete v.failed[cv];
        v.values[cv] = value;
        v.written.push(cv);
        this.step(v);
      }
      this.deps.log?.(address, plan.length ? `CV ${v.written.join(", ")} zurückgespielt` : "Alle CV-Werte stimmen schon", true);
    });
  }

  stop(text = "Abgebrochen") { if (this.current?.running) this.finish(this.current, text); }

  private start(o: Pick<CvJobView, "address" | "kind" | "track" | "total">, work: (v: CvJobView) => Promise<void>): CvJobView {
    if (this.current?.running) fail("Es werden gerade CVs gelesen oder geschrieben");
    if (this.waiting) fail("Der abgebrochene Vorgang wartet noch auf die letzte Antwort. Bitte in ein paar Sekunden noch einmal versuchen.");
    const reason = this.deps.busy(o.track);
    if (reason) fail(reason);
    const v: CvJobView = { ...o, done: 0, running: true, values: {}, failed: {}, written: [] };
    this.current = v;
    this.deps.changed?.();
    void work(v).then(() => this.finish(v), (e) => this.finish(v, textOf(e)));
    return v;
  }

  /** Eine Anfrage an die Zentrale; danach zählt nur noch ein Vorgang, den niemand beendet hat. */
  private async ask(v: CvJobView, request: () => Promise<number>): Promise<number> {
    const reason = v.running ? this.deps.busy(v.track) : "Abgebrochen";
    if (reason) throw new Abort(reason);
    this.waiting = true;
    try { return await request(); } finally {
      this.waiting = false;
      if (!v.running) throw new Abort("Abgebrochen"); // eslint-disable-line no-unsafe-finally
    }
  }

  private step(v: CvJobView) { v.done++; this.deps.changed?.(); }

  private finish(v: CvJobView, error?: string) {
    if (!v.running) return;
    v.running = false;
    if (error) {
      v.error = error;
      this.deps.log?.(v.address, `${v.kind === "read" ? "CVs lesen" : "CVs zurückspielen"}: ${error}${v.written.length ? ` Geschrieben: CV ${v.written.join(", ")}.` : ""}`, false);
    }
    this.deps.changed?.();
  }
}

const isSilent = (e: unknown) => { const x = e as { reason?: string; statusCode?: number }; return x.reason === "noAck" || x.statusCode === 504; };
const textOf = (e: unknown) => ((e as { reason?: string }).reason === "shortCircuit" ? "Kurzschluss auf dem Programmiergleis" : isSilent(e) ? NOBODY.split(".")[0]! : (e as Error).message);

export function registerCvRoutes(app: FastifyInstance, store: CvProfileStore, job: CvJob, int: (v: unknown, min: number, max: number, name?: string) => number) {
  type P = { Params: { addr: string } };
  const addr = (req: { params: { addr: string } }) => int(req.params.addr, 1, 9999, "address");
  app.get<P>("/api/cv-profiles/:addr", async (req) => store.get(addr(req)) ?? { values: {}, savedAt: 0 });
  app.put<P & { Body: { values?: unknown } }>("/api/cv-profiles/:addr", async (req) => store.save(addr(req), cleanCvValues(req.body?.values)));
  app.delete<P>("/api/cv-profiles/:addr", async (req) => ({ removed: store.remove(addr(req)) }));
  app.post<P & { Body: { track?: string; cvs?: unknown } }>("/api/cv-profiles/:addr/read", async (req) => {
    if (req.body?.track !== "prog" && req.body?.track !== "main") return fail("Gleis: prog oder main erwartet", 400);
    return job.startRead(addr(req), req.body.track, req.body.cvs);
  });
  app.post<P & { Body: { cvs?: unknown; withAddress?: boolean } }>("/api/cv-profiles/:addr/write", async (req) => job.startWrite(addr(req), req.body?.cvs, req.body?.withAddress === true));
  app.post("/api/cv-profiles/stop", async () => { job.stop(); return { ok: true }; });
}
