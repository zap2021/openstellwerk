import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import Fastify from "fastify";
import mqtt, { type IClientOptions, type MqttClient } from "mqtt";
import { afterEach, expect, it, vi } from "vitest";
import { JsonFile } from "./json-file.js";
import { maySubscribe, mayWrite, plainAddress } from "./mqtt-access.js";
import { MqttBroker, registerMqttRoutes } from "./mqtt-broker.js";
import { isLocal } from "./wled.js";

const open: MqttBroker[] = [];
const clients: MqttClient[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of clients.splice(0)) await c.endAsync(true).catch(() => {});
  for (const b of open.splice(0)) await b.close();
});

const freePort = () => new Promise<number>((resolve) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); }); });
type Options = Partial<ConstructorParameters<typeof MqttBroker>[0]>;
function broker(o: Options = {}) {
  const b = new MqttBroker({ addresses: () => ["192.168.1.5"], ...o });
  open.push(b);
  return b;
}
async function running(o: Options = {}) {
  const b = broker(o);
  const port = await freePort();
  await b.configure({ mode: "local", port });
  expect(b.view().running).toBe(true);
  return { b, port };
}
function connect(port: number, username?: string, password?: string, o: IClientOptions = {}, stream = () => net.connect(port, "127.0.0.1")): Promise<MqttClient> {
  const c = new mqtt.MqttClient(stream, { username, password, reconnectPeriod: 0, connectTimeout: 3000, ...o });
  clients.push(c);
  return new Promise((resolve, reject) => { c.once("connect", () => resolve(c)); c.once("error", reject); c.once("close", () => reject(new Error("closed"))); });
}
/** Der Server selbst, über seinen internen Zugang. */
const own = (b: MqttBroker) => { const e = b.endpoint()!; return connect(e.port, e.username, e.password); };
const inbox = (c: MqttClient) => { const got: string[] = []; c.on("message", (t, p) => got.push(`${t.replace("openstellwerk/vision/", "")}=${p.toString()}`)); return got; };
const gone = (c: MqttClient) => new Promise<void>((r) => c.once("close", () => r()));
const pause = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const device = (b: MqttBroker, name: string) => b.view().devices.find((d) => d.name === name)!;
const T = (rest: string) => `openstellwerk/vision/${rest}`;

it("Rechte: schreiben und lesen nur die eigenen, festen Themen", () => {
  expect(mayWrite("vision", "decke", T("decke/report"))).toBe(true);
  expect(mayWrite("vision", "decke", T("decke/status"))).toBe(true);
  for (const t of [T("decke/config"), T("tunnel/report"), "decke/report", "$SYS/x", T("decke/report/x"), T("decke")]) expect(mayWrite("vision", "decke", t)).toBe(false);
  for (const t of ["config", "drive", "assign", "error", "#"]) expect(maySubscribe("vision", "decke", T(`decke/${t}`))).toBe(true);
  for (const t of ["#", T("#"), T("+/config"), T("tunnel/config"), T("decke/report"), T("decke/+"), `$share/x/${T("decke/config")}`]) expect(maySubscribe("vision", "decke", t)).toBe(false);
});

it("lässt nur Absender aus dem Heimnetz zu, auch in IPv6-Schreibweise", () => {
  for (const a of ["127.0.0.1", "192.168.1.20", "::ffff:192.168.1.20", "10.0.0.3", "::1", "fe80::1", "fd00::5"]) expect([a, isLocal(plainAddress(a))]).toEqual([a, true]);
  for (const a of ["8.8.8.8", "::ffff:8.8.8.8", "172.32.0.1", "2001:4860:4860::8888", "", undefined]) expect([a, isLocal(plainAddress(a))]).toEqual([a, false]);
});

it("ist aus, bis man ihn einschaltet, und lässt sich wieder ausschalten", async () => {
  const b = broker();
  await b.ready;
  expect(b.view()).toMatchObject({ mode: "off", port: 1883, running: false, addresses: [], devices: [] });
  expect(b.endpoint()).toBeUndefined();
  const port = await freePort();
  await b.configure({ mode: "local", port });
  const { password } = b.add("schranke", "vision");
  const c = await connect(port, "schranke", password);
  const closed = gone(c);
  await b.configure({ mode: "off" });
  await closed;
  expect(b.view()).toMatchObject({ mode: "off", running: false });
  expect(device(b, "schranke").online).toBe(false);
  await expect(connect(port, "schranke", password)).rejects.toThrow();
});

it("lauscht je nach Einstellung nur auf diesem Rechner oder im Heimnetz", async () => {
  const { b, port } = await running();
  const reach = (host: string) => new Promise<boolean>((r) => { const s = net.connect(port, host, () => { s.destroy(); r(true); }); s.on("error", () => r(false)); });
  expect(b.view().addresses).toEqual([]);
  expect(await reach("127.0.0.1")).toBe(true);
  expect(await reach("127.0.0.2")).toBe(false); // antwortet nur, wenn der Broker auf allen Adressen lauscht
  await b.configure({ mode: "lan" });
  expect(b.view().addresses).toEqual(["192.168.1.5"]);
  expect(await reach("127.0.0.2")).toBe(true);
});

it("interner Zugang: nur für den Server, nur von diesem Rechner, je Start neu", async () => {
  const { b } = await running();
  await b.configure({ mode: "lan" });
  const e = b.endpoint()!;
  const server = await own(b);
  expect(server.connected).toBe(true);
  expect(() => b.add(e.username, "vision")).toThrow(/Name/);
  expect(JSON.stringify(b.view())).not.toContain(e.username);
  expect(JSON.stringify(b.view())).not.toContain(e.password);
  const other = () => net.connect({ port: e.port, host: "127.0.0.2", localAddress: "127.0.0.2" });
  await expect(connect(e.port, e.username, e.password, {}, other)).rejects.toThrow(/authorized/i);
  await vi.waitFor(() => expect(b.view().denied?.address).toBe("127.0.0.2"));
  expect((await connect(e.port, "a", b.add("a", "vision").password, {}, other)).connected).toBe(true);
  const up = vi.fn();
  b.onUp(up);
  await b.configure({ mode: "local" });
  expect(up).toHaveBeenCalledTimes(1);
  expect(b.endpoint()!.password).not.toBe(e.password);
  await expect(connect(e.port, e.username, e.password)).rejects.toThrow();
});

it("nennt, seit wann ein Gerät verbunden ist: bei mehreren Verbindungen die jüngste, die noch steht", async () => {
  const { b, port } = await running();
  const { password } = b.add("a", "vision");
  const since = () => device(b, "a").since;
  const c1 = await connect(port, "a", password, { clientId: "eins" });
  await vi.waitFor(() => expect(since()).toEqual(expect.any(Number)));
  const first = since()!;
  await pause(20);
  const c2 = await connect(port, "a", password, { clientId: "zwei" });
  await vi.waitFor(() => expect(since()).toBeGreaterThan(first));
  await c2.endAsync(true);
  await vi.waitFor(() => expect(since()).toBe(first));
  await c1.endAsync(true);
  await vi.waitFor(() => expect(device(b, "a").online).toBe(false));
  expect(device(b, "a")).not.toHaveProperty("since");
});

it("lässt nur bekannte Geräte mit richtigem Passwort herein und merkt sich die letzte Abweisung", async () => {
  const { b, port } = await running();
  const { password } = b.add("schranke", "vision");
  await expect(connect(port)).rejects.toThrow();
  await expect(connect(port, "schranke", "falsch")).rejects.toThrow(/authorized|password/i);
  await expect(connect(port, "fremd", password)).rejects.toThrow();
  await vi.waitFor(() => expect(b.view().denied).toMatchObject({ name: "fremd", address: "127.0.0.1" }));
  await connect(port, "schranke", password);
  await vi.waitFor(() => expect(device(b, "schranke")).toMatchObject({ kind: "vision", online: true, address: "127.0.0.1", since: expect.any(Number) }));
});

it.each([4, 5] as const)("hält Geräte in ihren eigenen Themen, ohne sie zu trennen (MQTT %i)", async (protocolVersion) => {
  const log = vi.fn();
  const { b, port } = await running({ log });
  const server = await own(b);
  const a = await connect(port, "a", b.add("a", "vision").password, { protocolVersion });
  const c = await connect(port, "c", b.add("c", "vision").password, { protocolVersion });
  const gotS = inbox(server), gotA = inbox(a), gotC = inbox(c);
  await server.subscribeAsync("openstellwerk/#");
  await server.publishAsync(T("a/config"), "echt", { retain: true, qos: 1 });
  for (const t of ["#", T("+/config"), T("a/#"), T("a/config"), "$SYS/#", "$refused"]) await c.subscribeAsync(t).catch(() => {});
  await a.subscribeAsync(T("a/#"));
  await c.subscribeAsync(T("c/#"));
  await a.publishAsync(T("a/config"), "böse", { retain: true, qos: 1 });
  await a.publishAsync(T("c/report"), "böse", { qos: 1 });
  await a.publishAsync(T("a/report"), "1", { qos: 1 });
  await server.publishAsync(T("a/drive"), "2", { qos: 1 });
  await vi.waitFor(() => expect(gotS).toEqual(["a/config=echt", "a/report=1", "a/drive=2"]));
  await vi.waitFor(() => expect(gotA).toEqual(["a/config=echt", "a/drive=2"])); // den eigenen Report bekommt es nicht zurück
  await pause();
  expect(gotC).toEqual([]);
  expect(a.connected && c.connected).toBe(true);
  await vi.waitFor(() => expect(device(b, "a")).toMatchObject({ last: { topic: T("a/report") }, refused: { topic: T("c/report") } }));
  expect(device(b, "c").refused?.topic).toBe("$refused");
  const later = await own(b);
  const got = inbox(later);
  await later.subscribeAsync("openstellwerk/#");
  await vi.waitFor(() => expect(got).toEqual(["a/config=echt"]));
  expect(log.mock.calls.filter(([text]) => text.includes("„a“"))).toHaveLength(1);
});

it("nennt ein verbotenes Thema höchstens einmal je Stunde im Verlauf", async () => {
  const log = vi.fn();
  const { b, port } = await running({ log });
  const a = await connect(port, "a", b.add("a", "vision").password);
  const now = vi.spyOn(performance, "now");
  const refuse = async (topic: string) => { await a.publishAsync(topic, "1", { qos: 1 }); await vi.waitFor(() => expect(device(b, "a").refused?.topic).toBe(topic)); };
  await refuse("x/1");
  await refuse("x/2");
  expect(log.mock.calls).toEqual([[expect.stringMatching(/„a“.*„x\/1“/), false]]);
  now.mockReturnValue(performance.now() + 3_700_000);
  await refuse("x/3");
  expect(log).toHaveBeenCalledTimes(2);
});

it("speichert Status, aber nie einen Report", async () => {
  const { b, port } = await running();
  const a = await connect(port, "a", b.add("a", "vision").password);
  await a.publishAsync(T("a/status"), "da", { retain: true, qos: 1 });
  await a.publishAsync(T("a/report"), "1", { retain: true, qos: 1 });
  const server = await own(b);
  const got = inbox(server);
  await server.subscribeAsync("openstellwerk/#");
  await pause();
  expect(got).toEqual(["a/status=da"]);
});

it("gleiche Kennung bei zwei Geräten: Keines wirft das andere hinaus", async () => {
  const { b, port } = await running();
  const a = await connect(port, "a", b.add("a", "vision").password, { clientId: "ESP" });
  const c = await connect(port, "c", b.add("c", "vision").password, { clientId: "ESP" });
  await pause();
  expect(a.connected && c.connected).toBe(true);
});

it.each([4, 5] as const)("liefert Verpasstes nicht nach, gemerkte Meldungen schon (MQTT %i)", async (protocolVersion) => {
  const { b, port } = await running();
  const { password } = b.add("a", "vision");
  const session: IClientOptions = { clean: false, clientId: "esp", protocolVersion, ...(protocolVersion === 5 ? { properties: { sessionExpiryInterval: 3600 } } : {}) };
  const first = await connect(port, "a", password, session);
  await first.subscribeAsync(T("a/#"), { qos: 1 });
  await first.endAsync();
  const server = await own(b);
  await server.publishAsync(T("a/drive"), "1", { qos: 1 });
  await server.publishAsync(T("a/config"), "neu", { qos: 1, retain: true });
  const again = await connect(port, "a", password, session);
  const got = inbox(again);
  await pause();
  expect(got).toEqual([]);
  await again.subscribeAsync(T("a/#"));
  await vi.waitFor(() => expect(got).toEqual(["a/config=neu"]));
});

it("letzter Wille: im eigenen Thema kommt er an, in einem fremden nicht", async () => {
  const { b, port } = await running();
  const { password } = b.add("a", "vision");
  b.add("c", "vision");
  const server = await own(b);
  const got = inbox(server);
  await server.subscribeAsync("openstellwerk/#");
  for (const topic of [T("a/status"), T("c/status"), T("a/config")]) (await connect(port, "a", password, { will: { topic, payload: Buffer.from("weg"), qos: 1, retain: true } })).stream.destroy();
  await vi.waitFor(() => expect(device(b, "a").refused?.topic).toBe(T("a/config")));
  expect(got).toEqual(["a/status=weg"]);
});

it("letzter Wille mit online: false geht auch nach einer Flut von Statusmeldungen durch, anderes nicht", async () => {
  const { b, port } = await running();
  const { password } = b.add("a", "vision");
  const server = await own(b);
  const got = inbox(server);
  await server.subscribeAsync("openstellwerk/#");
  const flood = async (will: string) => {
    const a = await connect(port, "a", password, { will: { topic: T("a/status"), payload: Buffer.from(will), qos: 1, retain: true } });
    for (let n = 0; n < 30; n++) void a.publishAsync(T("a/status"), "da", { qos: 1 }).catch(() => {});
    await a.publishAsync(T("a/report"), "Ende", { qos: 1 });
    a.stream.destroy();
    await pause(300);
  };
  await flood('{"online":true}');
  expect(got.filter((m) => m.includes("online"))).toEqual([]);
  await flood('{"type":"status","online":false,"version":1,"session":"s"}');
  expect(got.at(-1)).toMatch(/^a\/status=.*"online":false/);
  const later = await own(b), kept = inbox(later); // und es bleibt gespeichert
  await later.subscribeAsync("openstellwerk/#");
  await vi.waitFor(() => expect(kept).toHaveLength(1));
});

it("hält die Speichergrenze des Workers auch mit den Startoptionen des Pi-Dienstes ein", async () => {
  const unit = readFileSync(new URL("../../../deploy/openstellwerk.service", import.meta.url), "utf8");
  const options = /^Environment=NODE_OPTIONS=(.*)$/m.exec(unit)![1]!;
  expect(options).toBe("--max-old-space-size=256");
  const script = `
    import v8 from "node:v8";
    import { MqttBroker } from ${JSON.stringify(new URL("./mqtt-broker.ts", import.meta.url).href)};
    const main = () => v8.getHeapStatistics().heap_size_limit / 1048576;
    const before = main(), b = new MqttBroker({ addresses: () => [] });
    await b.configure({ mode: "local", port: ${await freePort()} });
    const worker = (await b.worker.getHeapStatistics()).heap_size_limit / 1048576;
    console.log(JSON.stringify({ before, after: main(), worker, running: b.view().running }));
    await b.close();`;
  const file = path.join(mkdtempSync(path.join(tmpdir(), "mqtt-")), "messen.mjs");
  writeFileSync(file, script);
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", file], { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, NODE_OPTIONS: options } });
  const m = JSON.parse(stdout) as { before: number; after: number; worker: number; running: boolean };
  expect(m.running).toBe(true);
  expect(m.worker).toBeLessThanOrEqual(128); // 64 MB alte Generation und die junge
  expect(m.after).toBe(m.before); // der Server selbst behält seine 256 MB
  expect(m.before).toBeGreaterThanOrEqual(256);
}, 30_000);

it("begrenzt Meldungen: Geräte 64 kB, Server 256 kB", async () => {
  const { b, port } = await running();
  const a = await connect(port, "a", b.add("a", "vision").password);
  const server = await own(b);
  const sizes: number[] = [];
  server.on("message", (_t, p) => sizes.push(p.length));
  await server.subscribeAsync("openstellwerk/#");
  await a.publishAsync(T("a/report"), Buffer.alloc(65_536), { qos: 1 }); // gezählt werden nur die Nutzdaten
  await a.publishAsync(T("a/report"), Buffer.alloc(65_537), { qos: 1 });
  await vi.waitFor(() => expect(device(b, "a").refused).toMatchObject({ topic: T("a/report"), tooBig: true }));
  expect(a.connected).toBe(true);
  await server.publishAsync(T("a/config"), Buffer.alloc(250_000), { qos: 1 });
  await vi.waitFor(() => expect(sizes).toEqual([65_536, 250_000]));
  const closed = gone(a);
  a.publish(T("a/report"), Buffer.alloc(300_000));
  await closed;
  await vi.waitFor(() => expect(device(b, "a").refused).toMatchObject({ topic: "", tooBig: true }));
});

it("begrenzt Meldungen je Sekunde und Zugang, ohne zu trennen", async () => {
  const log = vi.fn();
  const { b, port } = await running({ log });
  const { password } = b.add("a", "vision");
  const [a, a2] = [await connect(port, "a", password), await connect(port, "a", password)];
  const c = await connect(port, "c", b.add("c", "vision").password);
  const server = await own(b);
  const got = inbox(server);
  const from = (topic: string) => got.filter((m) => m.startsWith(`${topic}=`)).length;
  await server.subscribeAsync("openstellwerk/#");
  // Über zwei Verbindungen: Die Grenze gilt für den Zugang.
  await Promise.all(Array.from({ length: 100 }, (_, n) => (n % 2 ? a : a2).publishAsync(T("a/report"), "1", { qos: 1 })));
  await a.publishAsync(T("a/status"), "da", { qos: 1, retain: true }); // zählt nicht zu den Reports
  await c.publishAsync(T("c/report"), "1", { qos: 1 });
  await vi.waitFor(() => expect([from("a/status"), from("c/report")]).toEqual([1, 1]));
  expect(from("a/report")).toBeGreaterThanOrEqual(20);
  expect(from("a/report")).toBeLessThanOrEqual(25);
  expect(a.connected && a2.connected).toBe(true);
  await vi.waitFor(() => expect(device(b, "a").refused).toMatchObject({ topic: T("a/report"), tooFast: true }));
  expect(device(b, "c").refused).toBeUndefined();
  expect(log.mock.calls).toEqual([[expect.stringMatching(/„a“.*20 .*Sekunde/), false]]);
  await pause(1100);
  await a.publishAsync(T("a/report"), "wieder", { qos: 1 });
  await vi.waitFor(() => expect(got).toContain("a/report=wieder"));
  // Auch der Status darf nicht zur Flut werden.
  await Promise.all(Array.from({ length: 100 }, () => a.publishAsync(T("a/status"), "da", { qos: 1 })));
  await c.publishAsync(T("c/report"), "2", { qos: 1 });
  await vi.waitFor(() => expect(got).toContain("c/report=2"));
  expect(from("a/status")).toBeLessThanOrEqual(26);
});

it("begrenzt Verbindungen der Geräte; der Server kommt trotzdem herein", async () => {
  const { b, port } = await running();
  const { password } = b.add("a", "vision");
  await Promise.all(Array.from({ length: 50 }, () => connect(port, "a", password)));
  await expect(connect(port, "a", password)).rejects.toThrow(/authorized/i);
  expect((await own(b)).connected).toBe(true);
});

it("puffert vor der Anmeldung nur wenig", async () => {
  const { port } = await running();
  const s = net.connect(port, "127.0.0.1");
  s.on("error", () => {});
  const closed = new Promise<void>((r) => s.once("close", () => r()));
  s.write(Buffer.concat([Buffer.from([0x10, 0xc0, 0x9a, 0x0c]), Buffer.alloc(100_000)])); // Anmeldung, die 200 000 Byte ankündigt
  await closed;
});

it("neuer Zugang und neues Passwort gelten für die nächste Anmeldung, Löschen trennt sofort", async () => {
  const { b, port } = await running();
  for (let n = 0; n < 20; n++) {
    // Die Verbindung steht schon, die Anmeldung folgt unmittelbar auf das Anlegen.
    const socket = net.connect(port, "127.0.0.1");
    await new Promise<void>((r) => socket.once("connect", r));
    await connect(port, `a${n}`, b.add(`a${n}`, "vision").password, {}, () => socket);
  }
  const c = clients.at(-1)!;
  let closed = gone(c);
  const old = b.add("z", "vision").password;
  const next = b.renew("a19").password;
  expect(device(b, "a19").online).toBe(false);
  const d = await connect(port, "a19", next);
  await closed;
  b.renew("z");
  await expect(connect(port, "z", old)).rejects.toThrow();
  await vi.waitFor(() => expect(device(b, "a19").online).toBe(true));
  closed = gone(d);
  b.remove("a19");
  expect(device(b, "a19")).toBeUndefined();
  await closed;
  await expect(connect(port, "a19", next)).rejects.toThrow();
});

it.each([true, false])("nach dem Löschen findet ein neues Gerät gleichen Namens nichts vor, auch keinen letzten Willen (verbunden: %s)", async (connected) => {
  const { b, port } = await running();
  const server = await own(b);
  const a = await connect(port, "a", b.add("a", "vision").password, { will: { topic: T("a/status"), payload: Buffer.from("weg"), qos: 1, retain: true } });
  await a.publishAsync(T("a/status"), "da", { retain: true, qos: 1 });
  await server.publishAsync(T("a/config"), "alt", { retain: true, qos: 1 });
  await vi.waitFor(() => expect(device(b, "a").last).toBeDefined());
  const closed = gone(a);
  if (!connected) await a.endAsync();
  b.remove("a");
  const { password } = b.add("a", "vision");
  expect(device(b, "a")).toEqual({ name: "a", kind: "vision", online: false });
  await closed;
  await pause(700);
  expect(device(b, "a")).toEqual({ name: "a", kind: "vision", online: false });
  const d = await connect(port, "a", password);
  const got = inbox(d), all = inbox(server);
  await d.subscribeAsync(T("a/#"));
  await server.subscribeAsync("openstellwerk/#");
  await pause();
  expect([...got, ...all]).toEqual([]);
});

it("übersteht unsinnige Daten und stumme Verbindungen", async () => {
  const { b, port } = await running();
  for (const junk of ["GET / HTTP/1.1\r\n\r\n", Buffer.from([0x10, 0xff, 0xff, 0xff, 0x7f, 0, 4]), Buffer.from([0xf0, 0xff, 0xff])]) {
    const s = net.connect(port, "127.0.0.1");
    s.on("error", () => {});
    s.write(junk);
    await pause(50);
    s.destroy();
  }
  const silent = net.connect(port, "127.0.0.1");
  silent.on("error", () => {});
  const c = await connect(port, "a", b.add("a", "vision").password);
  expect(c.connected).toBe(true);
  const closed = new Promise<void>((r) => silent.once("close", () => r()));
  await b.configure({ mode: "off" });
  await closed;
});

it("belegter Port: Meldung statt Absturz, danach geht es mit einem anderen", async () => {
  const log = vi.fn();
  const taken = net.createServer();
  const port = await new Promise<number>((r) => taken.listen(0, "127.0.0.1", () => r((taken.address() as net.AddressInfo).port)));
  const b = broker({ log });
  await b.configure({ mode: "local", port });
  expect(b.view()).toMatchObject({ mode: "local", running: false, problem: expect.stringMatching(/belegt/) });
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/belegt/), false);
  taken.close();
  await b.configure({ port: await freePort() });
  expect(b.view().running).toBe(true);
  expect(b.view().problem).toBeUndefined();
});

it("Absturz des Workers: nach einer Sekunde wieder da, Zugänge gelten weiter", async () => {
  const { b, port } = await running();
  const { password } = b.add("a", "vision");
  const c = await connect(port, "a", password);
  await vi.waitFor(() => expect(device(b, "a").online).toBe(true));
  const closed = gone(c), up = vi.fn();
  b.onUp(() => { throw new Error("Fehler im Zuhörer"); });
  b.onUp(up);
  const t = performance.now();
  b.crashForTest();
  await vi.waitFor(() => expect(b.view().running).toBe(false));
  expect(b.view().problem).toMatch(/abgestürzt/);
  expect(device(b, "a").online).toBe(false);
  expect(b.endpoint()).toBeUndefined();
  await closed;
  await vi.waitFor(() => expect(b.view().running).toBe(true), 8000);
  expect(performance.now() - t).toBeGreaterThan(990);
  expect(b.view().problem).toBeUndefined();
  expect(up).toHaveBeenCalledTimes(1);
  expect((await connect(port, "a", password)).connected).toBe(true);
}, 15_000);

it("Absturzserie: ein Eintrag im Verlauf, einer für die Wiederkehr", async () => {
  const log = vi.fn();
  const { b } = await running({ log, restartMs: [10], stableMs: 1500 });
  for (let n = 0; n < 5; n++) {
    b.crashForTest();
    await vi.waitFor(() => expect(b.view().running).toBe(false));
    await vi.waitFor(() => expect(b.view().running).toBe(true), 8000);
  }
  expect(log.mock.calls).toEqual([[expect.stringMatching(/abgestürzt/), false]]);
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2), 4000);
  expect(log).toHaveBeenLastCalledWith(expect.stringMatching(/läuft wieder/), true);
}, 40_000);

it("Schließen hängt nie und lässt keinen Worker übrig: beim Start, im Betrieb, in der Pause nach einem Absturz", async () => {
  const port = await freePort();
  const free = () => new Promise<boolean>((r) => { const s = net.createServer().once("error", () => r(false)).listen(port, "127.0.0.1", () => s.close(() => r(true))); });
  for (const ms of [0, 5, 100, 300]) {
    const b = broker();
    const started = b.configure({ mode: "local", port });
    await pause(ms);
    await b.close();
    await started;
    expect(b.view().running).toBe(false);
    expect(await free()).toBe(true);
  }
  const b = broker({ restartMs: [50] });
  await b.configure({ mode: "local", port });
  b.crashForTest();
  await vi.waitFor(() => expect(b.view().running).toBe(false));
  await b.close();
  await pause(600);
  expect(b.view().running).toBe(false);
  expect(await free()).toBe(true);
}, 20_000);

it("Worker antwortet nie: nach der Zeitgrenze wie ein Absturz, Schließen geht jederzeit", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const log = vi.fn();
  const boot = new URL("data:text/javascript,while(true){}");
  const b = broker({ log, boot, startMs: 300, restartMs: [50] });
  await b.configure({ mode: "local", port: await freePort() });
  expect(b.view()).toMatchObject({ running: false, problem: expect.stringMatching(/startet gleich neu/) });
  await pause(800); // weitere vergebliche Starts
  expect(log.mock.calls).toEqual([[expect.stringMatching(/abgestürzt/), false]]);
  await b.close();

  const c = broker({ log, boot, startMs: 60_000 });
  const started = c.configure({ mode: "local", port: await freePort() });
  await pause(200);
  await c.close();
  await started;
  expect(c.view().problem).toBeUndefined();
  expect(log).toHaveBeenCalledTimes(1);
});

it("nimmt alte Geräte (MQTT 3.1) auch mit langem Namen an", async () => {
  const { b, port } = await running();
  const name = "n".repeat(32);
  const c = await connect(port, name, b.add(name, "vision").password, { protocolVersion: 3, protocolId: "MQIsdp", clientId: "k".repeat(23) });
  expect(c.connected).toBe(true);
});

it("mehrere Umstellungen kurz nacheinander: die letzte gilt", async () => {
  const b = broker();
  const [first, last] = [await freePort(), await freePort()];
  await Promise.all([b.configure({ mode: "local", port: first }), b.configure({ mode: "off" }), b.configure({ mode: "local", port: last })]);
  expect(b.view()).toMatchObject({ mode: "local", port: last, running: true });
  expect((await own(b)).connected).toBe(true);
});

it.each(["", "Schranke", "a/b", "a+", "a#", "$sys", "ä", "x".repeat(33), 5, undefined])("lehnt den Namen %j ab", (name) => {
  expect(() => broker().add(name, "vision")).toThrow(/Name/);
});
it("lehnt doppelte Namen, unbekannte Arten und unbrauchbare Einstellungen ab, ohne etwas zu ändern", async () => {
  const b = broker();
  b.add("a", "vision");
  expect(() => b.add("a", "vision")).toThrow(/schon/);
  for (const kind of ["wled", "toString", undefined]) expect(() => b.add("b", kind)).toThrow(/Art/);
  for (const port of [80, 65536, "x", 1883.5]) await expect(b.configure({ port })).rejects.toThrow(/Port/);
  for (const mode of ["ja", true, null]) await expect(b.configure({ mode })).rejects.toThrow();
  expect(b.view()).toMatchObject({ mode: "off", port: 1883, devices: [{ name: "a" }] });
});

it("speichert ohne Klartext und nur für den Dienst lesbar; startet beim nächsten Mal von selbst", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "mqtt-")), "mqtt.json");
  const port = await freePort();
  const b = broker({ file });
  const { password } = b.add("schranke", "vision");
  await b.configure({ mode: "local", port });
  JsonFile.flushPending();
  expect(readFileSync(file, "utf8")).not.toContain(password);
  expect(readFileSync(file, "utf8")).not.toContain(b.endpoint()!.username);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  await b.close();
  const again = broker({ file });
  await again.ready;
  expect((await connect(port, "schranke", password)).connected).toBe(true);
  expect(JSON.stringify(again.view())).not.toMatch(/hash|sha256/);
});

it("bestätigt neue Passwörter, Zugänge und Löschen erst, wenn sie gespeichert sind", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "mqtt-")), "mqtt.json");
  const port = await freePort(), b = broker({ file });
  await b.configure({ mode: "local", port });
  const stored = () => (JSON.parse(readFileSync(file, "utf8")) as { devices: { name: string; hash: string }[] }).devices;
  const { password } = b.add("a", "vision");
  expect(stored()).toHaveLength(1);
  const c = await connect(port, "a", password);
  const app = Fastify();
  registerMqttRoutes(app, b);
  const before = readFileSync(file, "utf8");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const flush = vi.spyOn(JsonFile.prototype, "flush").mockImplementation(() => { throw new Error("ENOSPC"); });
  for (const [method, url, payload] of [["POST", "/devices", { name: "neu" }], ["POST", "/devices/a/password", undefined], ["DELETE", "/devices/a", undefined]] as const) {
    const res = await app.inject({ method, url: `/api/mqtt${url}`, payload });
    expect([url, res.statusCode, res.json().message]).toEqual([url, 500, expect.stringMatching(/nicht gespeichert/)]);
  }
  await pause();
  expect(c.connected).toBe(true); // der alte Stand gilt weiter, auch im Worker
  expect((await connect(port, "a", password)).connected).toBe(true);
  expect(b.names()).toEqual(["a"]);
  flush.mockRestore();
  JsonFile.flushPending();
  expect(readFileSync(file, "utf8")).toBe(before);
  const hash = stored()[0]!.hash;
  b.renew("a");
  expect(stored()[0]!.hash).not.toBe(hash);
  b.remove("a");
  expect(stored()).toEqual([]);
  await app.close();
});

it("prüft mqtt.json streng: Bei einem Fehler bleibt der Broker aus", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "mqtt-")), "mqtt.json");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const d = { name: "a", kind: "vision", hash: `sha256$${"0".repeat(64)}` };
  const good = { mode: "off", port: 2000, devices: [d] };
  const load = (v: unknown) => { writeFileSync(file, JSON.stringify(v)); return broker({ file }).view(); };
  expect(load(good)).toMatchObject({ port: 2000, devices: [{ name: "a" }] });
  for (const bad of [null, {}, { ...good, port: 1 }, { ...good, mode: "an" }, { ...good, devices: [d, d] }, { ...good, devices: [{ ...d, name: "A" }] }, { ...good, devices: [{ ...d, kind: "x" }] }, { ...good, devices: [{ ...d, hash: "klartext" }] }])
    expect(load(bad)).toMatchObject({ mode: "off", port: 1883, devices: [] });
});

it("REST: anlegen zeigt das Passwort genau einmal", async () => {
  const app = Fastify();
  const b = broker();
  registerMqttRoutes(app, b);
  const made = await app.inject({ method: "POST", url: "/api/mqtt/devices", payload: { name: "schranke" } });
  expect(made.json()).toEqual({ name: "schranke", password: expect.stringMatching(/^[\w-]{24}$/) });
  expect(made.headers["cache-control"]).toBe("no-store");
  expect((await app.inject({ url: "/api/mqtt" })).json()).toMatchObject({ mode: "off", devices: [{ name: "schranke", kind: "vision" }] });
  expect((await app.inject({ url: "/api/mqtt" })).body).not.toContain(made.json().password);
  expect((await app.inject({ method: "POST", url: "/api/mqtt/devices", payload: { name: "schranke" } })).statusCode).toBe(400);
  expect((await app.inject({ method: "POST", url: "/api/mqtt/devices", payload: { name: "b", kind: "x" } })).statusCode).toBe(400);
  expect((await app.inject({ method: "POST", url: "/api/mqtt/devices/schranke/password" })).json().password).not.toBe(made.json().password);
  expect((await app.inject({ method: "DELETE", url: "/api/mqtt/devices/schranke" })).statusCode).toBe(200);
  expect((await app.inject({ method: "DELETE", url: "/api/mqtt/devices/schranke" })).statusCode).toBe(404);
  const port = await freePort();
  expect((await app.inject({ method: "PUT", url: "/api/mqtt", payload: { mode: "local", port } })).json()).toMatchObject({ mode: "local", running: true, port });
  await app.close();
});

it("fremder Broker eingestellt: Der eigene startet nicht und lässt sich nicht ändern", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "openstellwerk-mqtt-")), "mqtt.json");
  const port = await freePort(), stored = JSON.stringify({ mode: "lan", port, devices: [{ name: "decke", kind: "vision", hash: `sha256$${"0".repeat(64)}` }] });
  writeFileSync(file, stored);
  const external = { url: "mqtt://10.0.0.1", connected: false, problem: "nicht erreichbar" };
  const b = broker({ file, external: () => external });
  await b.ready;
  const app = Fastify();
  registerMqttRoutes(app, b);
  expect((await app.inject("/api/mqtt")).json()).toMatchObject({ running: false, addresses: [], external });
  for (const [method, url, payload] of [["PUT", "", { mode: "local" }], ["POST", "/devices", { name: "neu" }], ["POST", "/devices/decke/password", {}], ["DELETE", "/devices/decke", undefined]] as const) {
    const res = await app.inject({ method, url: `/api/mqtt${url}`, payload });
    expect([url, res.statusCode, res.json().message]).toEqual([url, 409, expect.stringMatching(/OPENSTELLWERK_MQTT_URL/)]);
  }
  await JsonFile.flushPending();
  expect(readFileSync(file, "utf8")).toBe(stored);
  await expect(connect(port)).rejects.toThrow();
  await app.close();
});
