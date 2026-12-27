import { describe, expect, it, vi } from "vitest";
import { CvJob } from "./cv-job.js";
import { CvProfileStore } from "./cv-profiles.js";

const noAck = () => Object.assign(new Error("No decoder acknowledge"), { statusCode: 422, reason: "noAck" });
const short = () => Object.assign(new Error("Short circuit on programming track"), { statusCode: 422, reason: "shortCircuit" });

function setup(decoder: Record<number, number>, saved?: Record<number, number>) {
  const cvs = new Map(Object.entries(decoder).map(([k, v]) => [Number(k), v]));
  const store = new CvProfileStore();
  if (saved) store.save(24, saved);
  const reads: number[] = [], writes: [number, number][] = [];
  const read = vi.fn(async (cv: number) => { reads.push(cv); if (!cvs.has(cv)) throw noAck(); return cvs.get(cv)!; });
  const write = vi.fn(async (cv: number, value: number) => { writes.push([cv, value]); cvs.set(cv, value); return value; });
  const busy = vi.fn((_track: "prog" | "main"): string | undefined => undefined);
  const job = new CvJob({ read, pomRead: (_a, cv) => read(cv), write, busy, store });
  const done = () => vi.waitFor(() => { if (job.view()?.running) throw new Error("läuft noch"); return job.view()!; }, { interval: 1 });
  return { cvs, store, reads, writes, read, write, busy, job, done };
}

describe("CVs lesen", () => {
  it("liest nacheinander und überspringt eine CV ohne Antwort", async () => {
    const t = setup({ 3: 20, 6: 7 });
    t.job.startRead(24, "prog", [3, 5, 6]);
    const v = await t.done();
    expect(v).toMatchObject({ address: 24, kind: "read", done: 3, total: 3, values: { 3: 20, 6: 7 } });
    expect(v.failed[5]).toContain("keine Antwort");
    expect(v.error).toBeUndefined();
    expect(t.store.get(24)).toBeUndefined(); // gesichert wird erst auf Wunsch
  });
  it("bricht nach drei CVs ohne Antwort ab", async () => {
    const t = setup({ 9: 1 });
    t.job.startRead(24, "prog", [1, 2, 3, 4, 9]);
    expect((await t.done()).error).toContain("richtigen Gleis");
    expect(t.reads).toEqual([1, 2, 3]);
  });
  it("endet bei Kurzschluss sofort", async () => {
    const t = setup({ 1: 1, 2: 2 });
    t.read.mockRejectedValueOnce(short());
    t.job.startRead(24, "prog", [1, 2]);
    expect((await t.done()).error).toContain("Kurzschluss");
    expect(t.read).toHaveBeenCalledTimes(1);
  });
  it("hört nach stop() auf", async () => {
    const t = setup({ 1: 1, 2: 2, 3: 3 });
    let release!: (n: number) => void;
    t.read.mockImplementationOnce(() => new Promise<number>((r) => { release = r; }));
    t.job.startRead(24, "prog", [1, 2, 3]);
    t.job.stop();
    expect(t.job.view()).toMatchObject({ running: false, error: "Abgebrochen" });
    release(1);
    await new Promise((r) => setTimeout(r, 5));
    expect(t.read).toHaveBeenCalledTimes(1);
  });
  it("hält einen neuen Vorgang zurück, bis die letzte Anfrage des alten beantwortet ist", async () => {
    const t = setup({ 1: 1, 2: 2 });
    let release!: (n: number) => void;
    t.read.mockImplementationOnce(() => new Promise<number>((r) => { release = r; }));
    t.job.startRead(24, "prog", [1]);
    t.job.stop();
    expect(() => t.job.startRead(24, "prog", [2])).toThrow(/letzte Antwort/);
    release(1);
    await new Promise((r) => setTimeout(r, 5));
    t.job.startRead(24, "prog", [2]);
    expect((await t.done()).values).toEqual({ 2: 2 });
  });
  it("startet nicht, solange die Anlage belegt ist, und keinen zweiten Vorgang", async () => {
    const t = setup({ 1: 1 });
    t.busy.mockReturnValueOnce("Es fährt noch eine Lok");
    expect(() => t.job.startRead(24, "prog", [1])).toThrow(expect.objectContaining({ statusCode: 409, message: "Es fährt noch eine Lok" }));
    t.job.startRead(24, "prog", [1]);
    expect(() => t.job.startRead(24, "prog", [1])).toThrow(expect.objectContaining({ statusCode: 409 }));
    await t.done();
  });
  it("endet, sobald unterwegs etwas losfährt", async () => {
    const t = setup({ 1: 1, 2: 2, 3: 3 });
    t.busy.mockReturnValueOnce(undefined).mockReturnValueOnce(undefined).mockReturnValue("Es fährt noch eine Lok");
    t.job.startRead(24, "prog", [1, 2, 3]);
    expect((await t.done()).error).toBe("Es fährt noch eine Lok");
    expect(t.reads).toEqual([1]);
  });
});

describe("CVs zurückspielen", () => {
  const saved = { 1: 3, 3: 20, 4: 15, 5: 200, 8: 145 };
  it("schreibt nichts, wenn der Hersteller nicht passt", async () => {
    const t = setup({ 1: 3, 3: 5, 8: 151 }, saved);
    t.job.startWrite(24, [3], false);
    expect((await t.done()).error).toContain("andere Lok");
    expect(t.writes).toEqual([]);
  });
  it("lehnt ab, wenn der Hersteller nicht gesichert ist oder nichts gesichert ist", () => {
    expect(() => setup({}, { 3: 20 }).job.startWrite(24, [3], false)).toThrow(/CV 8/);
    expect(() => setup({}).job.startWrite(24, [3], false)).toThrow(/gesichert/);
  });
  it("schreibt nichts, wenn der Hersteller nicht lesbar ist", async () => {
    const t = setup({ 3: 5 }, saved);
    t.job.startWrite(24, [3], false);
    expect((await t.done()).error).toBeTruthy();
    expect(t.writes).toEqual([]);
  });
  it("schreibt nur Abweichungen und lässt die Adresse stehen", async () => {
    const t = setup({ 1: 4, 3: 5, 4: 15, 5: 1, 8: 145 }, saved);
    t.job.startWrite(24, [1, 3, 4, 5], false);
    expect(await t.done()).toMatchObject({ written: [3, 5], values: { 1: 4, 3: 20, 4: 15, 5: 200 }, failed: {} });
    expect(t.writes).toEqual([[3, 20], [5, 200]]);
  });
  it("nennt geschriebene und offene CVs, wenn eine scheitert", async () => {
    const t = setup({ 3: 5, 4: 1, 5: 1, 8: 145 }, saved);
    t.write.mockImplementationOnce(async (_cv, v) => v).mockRejectedValueOnce(noAck());
    t.job.startWrite(24, [3, 4, 5], false);
    const v = await t.done();
    expect(v.written).toEqual([3]);
    expect(v.failed[4]).toBeTruthy();
    expect(v.error).toContain("CV 4");
    expect(v.error).toContain("CV 5");
    expect(t.write).toHaveBeenCalledTimes(2);
  });
  it("kennzeichnet eine CV als ungewiss, deren Schreiben beim Abbruch noch lief", async () => {
    const t = setup({ 3: 5, 8: 145 }, saved);
    let release!: (n: number) => void;
    t.write.mockImplementationOnce(() => new Promise<number>((r) => { release = r; }));
    t.job.startWrite(24, [3], false);
    await vi.waitFor(() => expect(t.write).toHaveBeenCalled());
    t.job.stop("Nothalt");
    release(20);
    await new Promise((r) => setTimeout(r, 5));
    expect(t.job.view()).toMatchObject({ running: false, error: "Nothalt", written: [] });
    expect(t.job.view()!.failed[3]).toContain("ungewiss");
  });
  it("glaubt dem Decoder nicht, wenn er einen anderen Wert meldet", async () => {
    const t = setup({ 3: 5, 8: 145 }, saved);
    t.write.mockResolvedValueOnce(5);
    t.job.startWrite(24, [3], false);
    const v = await t.done();
    expect(v.written).toEqual([]);
    expect(v.failed[3]).toContain("5");
  });
});
