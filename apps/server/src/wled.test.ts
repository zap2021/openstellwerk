import http from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isLocal, parseHost, WledDriver, type Device, type LightTarget } from "./wled.js";
import { WledSimulator } from "./wled-simulator.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`Bedingung nicht erfüllt: ${ok}`);
    await sleep(5);
  }
}

const RED: [number, number, number] = [255, 0, 0];
const BLACK = "000000";
const target = (leds: [number, number][], rgb: [number, number, number] = RED, deviceId = "d1", lightId = "l1"): LightTarget =>
  ({ lightId, output: { type: "wled", deviceId, leds }, on: rgb.some((c) => c > 0), rgb });

async function simulator(o: { leds?: number; name?: string } = { leds: 5 }) {
  const sim = new WledSimulator(o);
  const port = await sim.listen();
  cleanup.push(() => sim.close());
  return { sim, port, host: `127.0.0.1:${port}` };
}
function driver(hosts: string | Device[], o: { pollMs?: number; timeoutMs?: number } = {}) {
  let devices: Device[] = typeof hosts === "string" ? [{ id: "d1", name: "Stadt", kind: "wled", host: hosts }] : hosts;
  const log = vi.fn<(text: string, ok: boolean) => void>();
  const changed = vi.fn();
  const d = new WledDriver({ devices: () => devices, changed, log, pollMs: 50, ...o });
  cleanup.push(() => d.close());
  return { d, log, changed, setDevices: (next: Device[]) => { devices = next; d.refresh(); } };
}
async function rawServer(handler: http.RequestListener) {
  const s = http.createServer(handler);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  cleanup.push(() => { s.closeAllConnections(); s.close(); });
  return `127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const post = (host: string, body: unknown) =>
  fetch(`http://${host}/json/state`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("WledSimulator", () => {
  it("friert mit seg.i ein; Ende ausschließlich, Nummern ab Segmentanfang", async () => {
    const { sim, host } = await simulator({ leds: 6 });
    await post(host, { bri: 255, seg: { id: 0, start: 1, stop: 6, col: [[0, 0, 0]] } });
    await post(host, { seg: { id: 0, i: [1, 3, "FF0000"] } });
    expect(sim.leds).toEqual([BLACK, BLACK, "ff0000", "ff0000", BLACK, BLACK]);
    const state = await (await fetch(`http://${host}/json/state`)).json() as { seg: { frz: boolean }[] };
    expect(state.seg[0]!.frz).toBe(true);
  });

  it("zeigt nichts bei Einschalten und seg.i in einer Anfrage", async () => {
    const { sim, host } = await simulator({ leds: 2 });
    await post(host, { on: false, bri: 255, seg: { id: 0, col: [[0, 0, 0]] } });
    await post(host, { on: true, seg: { id: 0, i: [0, 2, "FF0000"] } });
    expect(sim.on).toBe(true);
    expect(sim.leds).toEqual([BLACK, BLACK]);
  });

  it("beendet die Einzelsteuerung beim Ausschalten und bei geänderter Segment-Eigenschaft", async () => {
    const { sim, host } = await simulator({ leds: 2 });
    const paint = async () => { await post(host, { seg: { id: 0, i: [0, 2, "FF0000"] } }); expect(sim.leds[0]).toBe("ff0000"); };
    await post(host, { bri: 255, seg: { id: 0, col: [[0, 0, 255]] } });
    await paint();
    await post(host, { on: false });
    expect(sim.leds).toEqual([BLACK, BLACK]);
    await post(host, { on: true });
    expect(sim.leds).toEqual(["0000ff", "0000ff"]);
    await paint();
    await post(host, { seg: { id: 0, col: [[0, 255, 0]] } });
    expect(sim.leds).toEqual(["00ff00", "00ff00"]);
  });

  it("lehnt mehr als 256 Farben ab und startet orange mit halber Helligkeit", async () => {
    const { sim, host } = await simulator({ leds: 300 });
    const i = Array.from({ length: 257 }, (_, n) => [n, "FF0000"]).flat();
    expect((await post(host, { seg: { id: 0, i } })).status).toBe(400);
    expect((await post(host, { seg: { id: 0, i: i.slice(2) } })).status).toBe(200);
    sim.restart();
    expect([sim.on, sim.bri]).toEqual([true, 128]);
    expect(new Set(sim.leds)).toEqual(new Set(["805000"]));
  });
});

describe("WledDriver", () => {
  it("färbt genau die LEDs des Raums, Ende eingeschlossen", async () => {
    const { sim, host } = await simulator();
    const { d } = driver(host);
    d.apply([target([[1, 3]])]);
    await until(() => sim.leds[1] === "ff0000");
    expect(sim.leds).toEqual([BLACK, "ff0000", "ff0000", "ff0000", BLACK]);
    await until(() => d.status(target([[1, 3]])).status === "ok");
  });

  it("schaltet erst ein und setzt danach Farben", async () => {
    const { sim, host } = await simulator();
    sim.on = false;
    const { d } = driver(host);
    d.apply([target([[0, 4]])]);
    await until(() => sim.leds.every((c) => c === "ff0000"));
    expect(sim.on).toBe(true);
    expect(sim.bri).toBe(255);
  });

  it("löscht LEDs, deren Raum es nicht mehr gibt", async () => {
    const { sim, host } = await simulator();
    const { d } = driver(host, { pollMs: 60_000 });
    d.apply([target([[0, 1]]), target([[3, 4]], RED, "d1", "l2")]);
    await until(() => sim.leds[0] === "ff0000" && sim.leds[4] === "ff0000");
    d.apply([target([[0, 1]])]);
    await until(() => sim.leds[4] === BLACK);
    expect(sim.leds).toEqual(["ff0000", "ff0000", BLACK, BLACK, BLACK]);
    d.apply([]);
    await until(() => sim.leds[0] === BLACK);
  });

  it("löscht LEDs ohne Raum auch, wenn das Gerät dabei neu eingerichtet wird", async () => {
    const { sim, host } = await simulator();
    const { d } = driver(host, { pollMs: 60_000 });
    d.apply([target([[0, 1]]), target([[3, 4]], RED, "d1", "l2")]);
    await until(() => sim.leds[0] === "ff0000" && sim.leds[4] === "ff0000" && d.views()[0]!.online);
    await post(host, { bri: 100 }); // Segment bleibt eingefroren, nur die Haupthelligkeit weicht ab
    d.apply([target([[0, 1]])]);
    await until(() => sim.bri === 255);
    await until(() => sim.leds.join() === ["ff0000", "ff0000", BLACK, BLACK, BLACK].join());
  });

  it("lässt ein Gerät ohne Lichter und LEDs ohne Raum in Ruhe", async () => {
    const { sim, host } = await simulator();
    const { d } = driver(host);
    await until(() => sim.requests >= 4);
    expect(sim.leds[0]).toBe("805000");
    d.apply([target([[0, 0]])]);
    await until(() => sim.leds[0] === "ff0000");
    await post(host, { seg: { id: 0, i: [4, "00FF00"] } });
    const seen = sim.requests;
    await until(() => sim.requests > seen + 6);
    expect(sim.leds[4]).toBe("00ff00");
  });

  it("stellt fremd geänderte LEDs beim Prüfen wieder her", async () => {
    const { sim, host } = await simulator();
    const { d } = driver(host);
    d.apply([target([[1, 3]])]);
    await until(() => sim.leds[1] === "ff0000");
    await post(host, { seg: { id: 0, i: [2, "00FF00"] } }); // Einzel-LED: am Zustand nicht zu erkennen
    await until(() => sim.leds[2] === "ff0000");
    await post(host, { on: false, bri: 10 });
    await until(() => sim.on && sim.bri === 255 && sim.leds[1] === "ff0000");
    await post(host, { seg: [{ id: 0, stop: 2 }, { id: 1, start: 2, stop: 5, col: [[0, 0, 255]] }] });
    await until(() => sim.leds.join() === [BLACK, "ff0000", "ff0000", "ff0000", BLACK].join());
  });

  it("sendet nach restart() den ganzen Stand neu", async () => {
    const { sim, host } = await simulator();
    const { d } = driver(host);
    d.apply([target([[1, 3]])]);
    await until(() => sim.leds[1] === "ff0000");
    sim.restart();
    expect(sim.leds[1]).not.toBe("ff0000");
    await until(() => sim.leds.join() === [BLACK, "ff0000", "ff0000", "ff0000", BLACK].join());
    expect(sim.bri).toBe(255);
  });

  it("teilt mehr als 256 Farbbereiche auf mehrere Anfragen auf", async () => {
    const { sim, host } = await simulator({ leds: 300 });
    const { d, log } = driver(host);
    d.apply(Array.from({ length: 300 }, (_, n) => target([[n, n]], n % 2 ? [0, 0, 255] : RED, "d1", `l${n}`)));
    const want = Array.from({ length: 300 }, (_, n) => (n % 2 ? "0000ff" : "ff0000")).join();
    await until(() => sim.leds.join() === want);
    expect(log).not.toHaveBeenCalled();
  });

  it("hat bei 100 schnellen Änderungen nie zwei Anfragen offen und endet beim letzten Wert", async () => {
    const { sim, host } = await simulator();
    const { d } = driver(host, { pollMs: 60_000 });
    for (let n = 1; n <= 100; n++) {
      d.apply([target([[0, 4]], [n, 0, 0])]);
      if (n % 10 === 0) await sleep(1);
    }
    await until(() => sim.leds[0] === "640000");
    await sleep(30);
    expect(sim.leds).toEqual(Array(5).fill("640000"));
    expect(sim.maxParallel).toBe(1);
    expect(sim.requests).toBeLessThan(50);
  });

  it("fragt nur das Gerät, dessen Lichter sich geändert haben", async () => {
    const a = await simulator(), b = await simulator();
    const { d } = driver([{ id: "a", name: "A", kind: "wled", host: a.host }, { id: "b", name: "B", kind: "wled", host: b.host }], { pollMs: 60_000 });
    d.apply([target([[0, 0]], RED, "a"), target([[0, 0]], RED, "b", "l2")]);
    await until(() => a.sim.leds[0] === "ff0000" && b.sim.leds[0] === "ff0000" && d.views().every((v) => v.online));
    let before = -1; // apply fiel in den ersten Kontakt, der zweite Durchgang muss erst durch sein
    while (before !== b.sim.requests) { before = b.sim.requests; await sleep(50); }
    d.apply([target([[0, 0]], [0, 255, 0], "a"), target([[0, 0]], RED, "b", "l2")]);
    await until(() => a.sim.leds[0] === "00ff00");
    expect(b.sim.requests).toBe(before);
  });

  it("meldet offline nach zwei Fehlversuchen und online nach Wiederkehr, je ein Verlaufseintrag", async () => {
    const { sim, port, host } = await simulator();
    const { d, log, changed } = driver(host);
    const t = target([[1, 3]]);
    d.apply([t]);
    expect(d.status(t).status).toBe("offline"); // noch kein Kontakt
    await until(() => d.status(t).status === "ok");
    expect(log).not.toHaveBeenCalled();
    await sleep(200);
    const calls = changed.mock.calls.length;
    await sleep(200);
    expect(changed).toHaveBeenCalledTimes(calls); // Prüfen allein ist keine Neuigkeit

    await sim.close();
    await until(() => d.status(t).status === "offline");
    await sleep(200);
    expect(log.mock.calls).toEqual([["ESP „Stadt“ nicht erreichbar", false]]);
    expect(d.views()[0]).toMatchObject({ id: "d1", name: "Stadt", online: false, message: "nicht erreichbar" });
    expect(changed).toHaveBeenCalledTimes(calls + 1);

    d.apply([target([[1, 3]], [0, 255, 0])]); // vorgemerkt
    sim.restart();
    await sim.listen(port);
    await until(() => d.status(t).status === "ok");
    expect(sim.leds).toEqual([BLACK, "00ff00", "00ff00", "00ff00", BLACK]);
    expect(log.mock.calls.slice(1)).toEqual([["ESP „Stadt“ wieder erreichbar", true]]);
    expect(changed).toHaveBeenCalledTimes(calls + 2);
  });

  it("bleibt nach einem einzelnen Fehler online und sendet bald noch einmal", async () => {
    const { sim, host } = await simulator();
    const { d, log } = driver(host, { pollMs: 60_000, timeoutMs: 100 });
    const t = target([[0, 4]]);
    d.apply([t]);
    await until(() => d.status(t).status === "ok");
    sim.hang = true;
    const seen = sim.requests;
    d.apply([target([[0, 4]], [0, 255, 0])]);
    await until(() => sim.requests > seen);
    sim.hang = false;
    await sleep(150);
    expect(d.status(t).status).toBe("ok");
    await until(() => sim.leds[0] === "00ff00");
    expect(log).not.toHaveBeenCalled();
  });

  it("meldet die Rückkehr auch, wenn das Gerät schon beim Start fehlte", async () => {
    const { sim, port, host } = await simulator();
    await sim.close();
    const { d, log } = driver(host);
    await until(() => log.mock.calls.length > 0);
    await sim.listen(port);
    await until(() => d.views()[0]!.online);
    expect(log.mock.calls).toEqual([["ESP „Stadt“ nicht erreichbar", false], ["ESP „Stadt“ wieder erreichbar", true]]);
  });

  it("meldet keine Wiederkehr, wenn vorher kein Ausfall gemeldet wurde", async () => {
    const { sim, host } = await simulator();
    sim.hang = true;
    const { d, log } = driver(host, { timeoutMs: 100 });
    await until(() => sim.requests > 0);
    sim.hang = false; // ein Fehlversuch, dann der erste Kontakt
    await until(() => d.views()[0]!.online);
    expect(log).not.toHaveBeenCalled();
  });

  it("bricht bei einem hängenden Gerät nach timeoutMs ab", async () => {
    const { sim, host } = await simulator();
    sim.hang = true;
    const { d, log } = driver(host, { timeoutMs: 100 });
    const start = Date.now();
    d.apply([target([[1, 3]])]);
    expect(Date.now() - start).toBeLessThan(50);
    await until(() => log.mock.calls.length === 1);
    expect(Date.now() - start).toBeGreaterThanOrEqual(190);
    expect(Date.now() - start).toBeLessThan(1000);
    sim.hang = false;
    await until(() => sim.leds[1] === "ff0000");
  });

  it("meldet LED-Nummern über der Kettenlänge am Raum, die übrigen leuchten", async () => {
    const { sim, host } = await simulator({ leds: 10 });
    const { d } = driver(host);
    const long = target([[8, 12]]), fine = target([[0, 1]], RED, "d1", "l2");
    d.apply([long, fine]);
    await until(() => d.views()[0]!.online);
    expect(sim.leds).toEqual(["ff0000", "ff0000", ...Array(6).fill(BLACK), "ff0000", "ff0000"]);
    expect(d.status(long)).toEqual({ status: "error", message: expect.stringMatching(/nur 10 LEDs/) });
    expect(d.status(fine)).toEqual({ status: "ok" });
  });

  it("meldet ein unbekanntes Gerät am Raum", () => {
    const { d } = driver([]);
    expect(d.status(target([[0, 1]]))).toEqual({ status: "error", message: "Gerät fehlt" });
  });

  it("folgt keiner Weiterleitung und liest höchstens 64 kB", async () => {
    const { sim, host } = await simulator();
    const redirect = await rawServer((_, res) => { res.writeHead(302, { location: `http://${host}/json/info` }).end(); });
    let sent = 0;
    const endless = await rawServer((_, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      const t = setInterval(() => { sent += 16_384; res.write(" ".repeat(16_384)); }, 1);
      res.on("close", () => clearInterval(t));
    });
    const { d } = driver([]);
    await expect(d.probe(redirect)).rejects.toMatchObject({ statusCode: 400, message: "Dort antwortet kein WLED" });
    expect(sim.requests).toBe(0);
    await expect(d.probe(endless)).rejects.toMatchObject({ statusCode: 400, message: "Dort antwortet kein WLED" });
    expect(sent).toBeLessThan(1_000_000);
  });

  it("probe liest Name, Version, LED-Zahl und MAC und unterscheidet die Fehler", async () => {
    const { sim, host } = await simulator({ leds: 42, name: "Bahnhof" });
    const { d } = driver([], { timeoutMs: 100 });
    expect(await d.probe(` ${host} `)).toEqual({ name: "Bahnhof", version: expect.any(String), ledCount: 42, mac: expect.stringMatching(/^[0-9a-f]{12}$/) });
    const other = await rawServer((_, res) => { res.end("<html>Router</html>"); });
    await expect(d.probe(other)).rejects.toMatchObject({ statusCode: 400, message: "Dort antwortet kein WLED" });
    const json = await rawServer((_, res) => { res.end("null"); });
    await expect(d.probe(json)).rejects.toMatchObject({ statusCode: 400, message: "Dort antwortet kein WLED" });
    const banner = net.createServer((s) => { s.on("error", () => {}); s.end("SSH-2.0-OpenSSH\r\n"); });
    await new Promise<void>((r) => banner.listen(0, "127.0.0.1", r));
    cleanup.push(() => banner.close());
    await expect(d.probe(`127.0.0.1:${(banner.address() as AddressInfo).port}`)).rejects.toMatchObject({ statusCode: 400, message: "Dort antwortet kein WLED" });
    sim.hang = true;
    await expect(d.probe(host)).rejects.toMatchObject({ statusCode: 400, message: `${host} nicht erreichbar` });
    await sim.close();
    await expect(d.probe(host)).rejects.toMatchObject({ statusCode: 400, message: `${host} nicht erreichbar` });
    await expect(d.probe("a/b")).rejects.toMatchObject({ statusCode: 400 });
  });

  it("identify zeigt eine LED weiß und stellt danach den Stand wieder her", async () => {
    const { sim, host } = await simulator();
    const { d } = driver(host);
    d.apply([target([[1, 3]])]);
    await until(() => sim.leds[1] === "ff0000");
    await d.identify("d1", 2);
    expect(sim.leds).toEqual([BLACK, "ff0000", "ffffff", "ff0000", BLACK]);
    await sleep(300);
    expect(sim.leds[2]).toBe("ffffff"); // auch über ein Prüfen hinweg
    await d.identify("d1", 4); // löst die vorige ab
    expect(sim.leds).toEqual([BLACK, "ff0000", "ff0000", "ff0000", "ffffff"]);
    await sleep(2500);
    expect(sim.leds[4]).toBe("ffffff");
    await until(() => sim.leds.join() === [BLACK, "ff0000", "ff0000", "ff0000", BLACK].join());
    expect(sim.maxParallel).toBe(1);
  }, 10_000);

  it("drei identify kurz hintereinander: am Ende ist der Sollstand überall wiederhergestellt, keine LED bleibt weiß", async () => {
    const { sim, host } = await simulator();
    const { d } = driver(host);
    d.apply([target([[1, 3]])]);
    await until(() => sim.leds[1] === "ff0000");
    const results = await Promise.allSettled([d.identify("d1", 0), d.identify("d1", 2), d.identify("d1", 4)]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected", "fulfilled"]); // nur LED 4 hat geleuchtet
    expect((results[0] as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 });
    expect(sim.leds[4]).toBe("ffffff");
    await until(() => sim.leds.join() === [BLACK, "ff0000", "ff0000", "ff0000", BLACK].join(), 6000);
    await sleep(500);
    expect(sim.leds).toEqual([BLACK, "ff0000", "ff0000", "ff0000", BLACK]);
    expect(sim.maxParallel).toBe(1);
  }, 12_000);

  it("identify lehnt falsche Nummern, unbekannte und nicht erreichbare Geräte ab", async () => {
    const { sim, host } = await simulator();
    const { d } = driver(host);
    await expect(d.identify("d1", 5)).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/nur 5 LEDs/) });
    await expect(d.identify("d1", -1)).rejects.toMatchObject({ statusCode: 400 });
    await expect(d.identify("weg", 0)).rejects.toMatchObject({ statusCode: 404 });
    await sim.close();
    await expect(d.identify("d1", 0)).rejects.toMatchObject({ statusCode: 503 });
  });

  it("refresh übernimmt neue, umgezogene und entfernte Geräte", async () => {
    const a = await simulator(), b = await simulator({ leds: 7 });
    const { d, changed, setDevices } = driver([]);
    const t = target([[0, 0]]);
    d.apply([t]);
    setDevices([{ id: "d1", name: "Stadt", kind: "wled", host: a.host }]);
    expect(d.status(t).status).toBe("offline");
    await until(() => a.sim.leds[0] === "ff0000" && d.status(t).status === "ok");
    setDevices([{ id: "d1", name: "Stadt", kind: "wled", host: b.host }]);
    expect(d.views()).toEqual([{ id: "d1", name: "Stadt", online: false }]);
    const before = a.sim.requests;
    await until(() => b.sim.leds[0] === "ff0000" && d.status(t).status === "ok");
    expect(d.views()[0]!.ledCount).toBe(7);
    setDevices([]);
    expect(d.views()).toEqual([]);
    expect(d.status(t).message).toBe("Gerät fehlt");
    const after = b.sim.requests, calls = changed.mock.calls.length;
    await sleep(200);
    expect([a.sim.requests, b.sim.requests]).toEqual([before, after]);
    expect(changed).toHaveBeenCalledTimes(calls);
  });

  it("close bricht laufende Anfragen ab und sendet nichts mehr", async () => {
    const { sim, host } = await simulator();
    const { d, log, changed } = driver(host, { timeoutMs: 100 });
    d.apply([target([[0, 4]])]);
    await until(() => d.views()[0]!.online);
    sim.hang = true;
    const open = sim.requests;
    await until(() => sim.requests > open);
    changed.mockClear();
    const before = sim.requests;
    d.close();
    d.apply([target([[0, 4]], [0, 0, 255])]);
    d.refresh();
    sim.hang = false;
    await sleep(250);
    expect(sim.requests).toBe(before);
    expect(sim.leds[0]).toBe("ff0000");
    expect(log).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("Bestätigung durch das Gerät", () => {
  it("gilt erst als an, wenn der ESP den Befehl angenommen hat", async () => {
    const { sim, host } = await simulator();
    const { d, changed } = driver(host, { timeoutMs: 300, pollMs: 60_000 });
    const off = target([[1, 2]], [0, 0, 0]), on = target([[1, 2]]);
    d.apply([off]);
    await until(() => d.status(off).status === "ok");
    sim.hang = true;
    d.apply([on]);
    expect(d.status(on).status).toBe("pending");
    await sleep(100);
    expect(d.status(on).status).toBe("pending");
    sim.hang = false;
    changed.mockClear();
    await until(() => d.status(on).status === "ok");
    expect(sim.leds[1]).toBe("ff0000");
    expect(changed).toHaveBeenCalled(); // die Browser erfahren davon
    d.apply([target([[1, 2]], [90, 0, 0])]);
    expect(d.status(target([[1, 2]], [90, 0, 0])).status).toBe("ok"); // Dimmen lässt die Anzeige nicht flackern
  });

  it.each([{ success: false }, { error: 3 }, {}, null])("nimmt %j auf einen Farbbefehl nicht als Erfolg", async (answer) => {
    let ready = false;
    const host = await rawServer((q, r) => {
      const send = (v: unknown) => r.setHeader("content-type", "application/json").end(JSON.stringify(v));
      if (q.url === "/json/info") return send({ ver: "0.15.0", name: "X", mac: "", leds: { count: 5 } });
      if (q.method === "GET") return send({ on: true, bri: 255, seg: [{ id: 0, start: 0, stop: 5, on: true, bri: 255, frz: true }] });
      ready = true;
      send(answer);
    });
    const { d } = driver(host);
    const t = target([[0, 1]]);
    d.apply([t]);
    await until(() => ready && d.status(t).status === "offline" && !!d.status(t).message);
    expect(d.status(t).message).toMatch(/abgelehnt/);
  });

  it("vergleicht auch bei dauerndem Dimmen regelmäßig alles", async () => {
    const { sim, host } = await simulator();
    const { d } = driver(host, { pollMs: 150 });
    const both = (g: number) => [target([[0, 0]]), target([[4, 4]], [0, g, 0], "d1", "l2")];
    d.apply(both(1));
    await until(() => sim.leds[0] === "ff0000" && sim.leds[4] === "000100");
    sim.delayMs = 10; // ein echter ESP: Bis er fertig ist, steht der nächste Wert schon an
    let g = 1;
    const dim = setInterval(() => d.apply(both((g = (g % 250) + 1))), 1);
    cleanup.push(() => clearInterval(dim));
    await sleep(400); // die erste geplante Prüfung ist durch, die nächste käme erst nach dem Dimmen
    await post(host, { seg: { id: 0, i: [0, 1, "0000FF"] } }); // jemand ändert die Farbe an OpenStellwerk vorbei
    await until(() => sim.leds[0] === "ff0000", 1500);
  });
});

describe("nur im Heimnetz", () => {
  it.each(["192.168.1.7", "10.0.0.1", "172.31.0.1", "127.0.0.1", "169.254.3.4", "100.100.1.1", "::1", "fe80::1", "fd12::1"])("%s ist erlaubt", (ip) => { expect(isLocal(ip)).toBe(true); });
  it.each(["8.8.8.8", "172.32.0.1", "100.128.0.1", "192.169.0.1", "0.0.0.0", "2001:db8::1", "::", "::ffff:8.8.8.8", "wled.local", ""])("%s nicht", (ip) => { expect(isLocal(ip)).toBe(false); });

  it("fragt eine Adresse im Internet nicht an und sagt, warum", async () => {
    const fetching = vi.spyOn(globalThis, "fetch");
    cleanup.push(() => fetching.mockRestore());
    const { d } = driver("203.0.113.9");
    await expect(d.probe("203.0.113.9")).rejects.toMatchObject({ statusCode: 400, message: "Diese Adresse liegt nicht im Heimnetz" });
    await until(() => d.views()[0]!.message !== undefined);
    expect(d.views()[0]!.message).toBe("Diese Adresse liegt nicht im Heimnetz");
    expect(fetching).not.toHaveBeenCalled();
  });

  it("löst Namen selbst auf", async () => {
    const { port } = await simulator();
    expect(await driver([]).d.probe(`localhost:${port}`)).toMatchObject({ ledCount: 5 });
  });
});

describe("parseHost", () => {
  it.each(["http://x", "a/b", "a b", "", "x:0", "x:70000", "user@x", "x:", "300.1.1.1", "1.2.3", "0x7f.1", "-x", "a..b", "[::1]", "x?y", "x#y"])("lehnt %s ab", (v) => {
    let e: unknown;
    try { parseHost(v); } catch (x) { e = x; }
    expect(e).toMatchObject({ statusCode: 400 });
  });
  it("lehnt ab, was kein Text ist", () => { expect(() => parseHost(5)).toThrow(); expect(() => parseHost(undefined)).toThrow(); });
  it.each([["wled-stadt.local", "wled-stadt.local"], ["192.168.1.7", "192.168.1.7"], [" WLED:8090 ", "wled:8090"], ["10.0.0.1:80", "10.0.0.1"]])("nimmt %s", (v, out) => {
    expect(parseHost(v)).toBe(out);
  });
});
