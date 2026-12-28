import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import mqtt, { type MqttClient } from "mqtt";
import { afterEach, expect, it, vi } from "vitest";
import { MqttBroker } from "./mqtt-broker.js";
import { MqttLink } from "./mqtt-link.js";

const brokers: MqttBroker[] = [];
const links: MqttLink[] = [];
const clients: MqttClient[] = [];
const servers: net.Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const l of links.splice(0)) await l.close();
  for (const c of clients.splice(0)) await c.endAsync(true).catch(() => {});
  for (const b of brokers.splice(0)) await b.close();
  for (const s of servers.splice(0)) s.close();
});

const freePort = () => new Promise<number>((resolve) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); }); });
function broker(o: Partial<ConstructorParameters<typeof MqttBroker>[0]> = {}) {
  const b = new MqttBroker({ addresses: () => [], restartMs: [50], ...o });
  brokers.push(b);
  return b;
}
async function running(o: Parameters<typeof broker>[0] = {}) {
  const b = broker(o);
  await b.configure({ mode: "local", port: await freePort() });
  expect(b.view().running).toBe(true);
  return b;
}
function link(...args: ConstructorParameters<typeof MqttLink>) {
  const [target, o] = args;
  const l = new MqttLink(target, { retryMs: [50], stableMs: 50, ...o });
  links.push(l);
  const got: string[] = [], changes: boolean[] = [], dropped: string[] = [];
  l.onDropped((t) => dropped.push(t.replace("openstellwerk/vision/", "")));
  l.onMessage((t, p, retained) => got.push(`${t.replace("openstellwerk/vision/", "")}=${p.toString()}${retained ? " (gespeichert)" : ""}`));
  l.onChange((c) => changes.push(c));
  return { l, got, changes, dropped };
}
const up = (l: MqttLink) => vi.waitFor(() => expect(l.connected).toBe(true), 8000);
async function connect(b: MqttBroker, username: string, password: string) {
  const c = mqtt.connect({ host: "127.0.0.1", port: b.view().port, username, password, reconnectPeriod: 0 });
  clients.push(c);
  await new Promise<void>((resolve, reject) => { c.once("connect", () => resolve()); c.once("error", reject); });
  return c;
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const T = (rest: string) => `openstellwerk/vision/${rest}`;
/** Der eigene Broker, angesprochen wie ein fremder. */
const foreign = (b: MqttBroker) => { const { port, username, password } = b.endpoint()!; return { url: `mqtt://127.0.0.1:${port}`, username, password }; };

it("spricht mit dem eigenen Broker: Status und Reports kommen an, Nachrichten gehen hinaus", async () => {
  const b = await running();
  const cam = await connect(b, "decke", b.add("decke", "vision").password);
  await cam.publishAsync(T("decke/status"), "vorher", { qos: 1, retain: true });
  const { l, got, changes } = link(b);
  expect(l.connected).toBe(false);
  await up(l);
  await vi.waitFor(() => expect(got).toEqual(["decke/status=vorher (gespeichert)"]));
  cam.publish(T("decke/report"), "r1");
  await vi.waitFor(() => expect(got).toHaveLength(2));
  expect(got[1]).toBe("decke/report=r1");
  expect(changes).toEqual([true]);

  l.publish(T("decke/config"), { type: "config" }, { retain: true, qos: 1 });
  await pause(100);
  const read: [string, boolean][] = [];
  cam.on("message", (_t, p, packet) => read.push([p.toString(), packet.retain]));
  await cam.subscribeAsync(T("decke/#"));
  await vi.waitFor(() => expect(read).toEqual([['{"type":"config"}', true]]));
  l.publish(T("decke/drive"), { type: "drive" });
  await vi.waitFor(() => expect(read[1]).toEqual(['{"type":"drive"}', false]));
});

it("wartet auf den Broker und findet ihn nach Absturz, Aus und Ein von selbst wieder", async () => {
  const b = broker();
  const { l, got, changes } = link(b);
  await pause(100);
  expect(l.connected).toBe(false);
  await b.configure({ mode: "local", port: await freePort() });
  await up(l);
  b.crashForTest();
  await vi.waitFor(() => expect(changes).toEqual([true, false, true]), 8000);
  await b.configure({ mode: "off" });
  await vi.waitFor(() => expect(l.connected).toBe(false));
  await b.configure({ mode: "local", port: await freePort() });
  await up(l);
  expect(changes).toEqual([true, false, true, false, true]);
  const cam = await connect(b, "decke", b.add("decke", "vision").password);
  cam.publish(T("decke/report"), "danach");
  await vi.waitFor(() => expect(got).toEqual(["decke/report=danach"]));
}, 20_000);

it("hängt der Worker, ohne zu enden, lässt der Client ihn neu starten", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  // Der echte Broker, der auf „kick“ hin in eine Endlosschleife gerät.
  const boot = path.join(mkdtempSync(path.join(tmpdir(), "openstellwerk-boot-")), "boot.mjs");
  writeFileSync(boot, `import { parentPort } from "node:worker_threads";
await import(${JSON.stringify(new URL("./mqtt-worker-boot.mjs", import.meta.url).href)});
parentPort.on("message", (m) => { if (m.type === "kick") while (true); });`);
  const log = vi.fn();
  const b = await running({ boot: pathToFileURL(boot), log, restartMs: [400] });
  b.add("decke", "vision");
  const { l, changes } = link(b, { keepaliveS: 1 });
  await up(l);
  const old = b.endpoint()!.password;
  b.renew("decke");
  await pause(300);
  expect(b.view().running).toBe(true); // von außen ist nichts zu sehen
  await vi.waitFor(() => expect(b.view().running).toBe(false), 5000);
  const t = performance.now();
  await vi.waitFor(() => expect(changes).toEqual([true, false, true]), 8000);
  expect(performance.now() - t).toBeGreaterThan(300); // nicht schneller als nach einem Absturz
  expect(log.mock.calls).toEqual([[expect.stringMatching(/abgestürzt/), false]]);
  // Eine verspätete Meldung über den alten Broker trifft den neuen nicht.
  b.restartHung(old);
  await pause(200);
  expect(b.view().running).toBe(true);
}, 20_000);

it("hängt der Worker schon vor der Anmeldung, gilt dasselbe", async () => {
  const b = { endpoint: () => ({ port, username: "x", password: "p" }), onUp: () => {}, restartHung: vi.fn() };
  const silent = net.createServer(() => {}).listen(0, "127.0.0.1");
  servers.push(silent);
  await new Promise((r) => silent.once("listening", r));
  const { port } = silent.address() as net.AddressInfo;
  link(b, { connectMs: 200 });
  await vi.waitFor(() => expect(b.restartHung).toHaveBeenCalledWith("p"), 3000);
});

it("bringt eine Abmeldung durch Broker und Client, auch wenn sich davor alles staute", async () => {
  const b = await running();
  for (const name of ["letzter-wille", "geordnet"]) {
    const { password } = b.add(name, "vision"), topic = T(`${name}/status`);
    const { l, got, dropped } = link(b);
    await up(l);
    const offline = '{"type":"status","online":false}';
    const c = mqtt.connect({ host: "127.0.0.1", port: b.view().port, username: name, password, reconnectPeriod: 0, will: { topic, payload: Buffer.from(offline), qos: 1, retain: true } });
    clients.push(c);
    await new Promise<void>((resolve) => c.once("connect", () => resolve()));
    // Rückstau im Hauptprozess: Alles, was der Broker durchließ, kommt danach in einem Zug an.
    const inner = l as unknown as { receive: (...a: unknown[]) => void }, real = inner.receive.bind(l), waiting: unknown[][] = [];
    inner.receive = (...a) => { waiting.push(a); };
    const online = () => c.publishAsync(topic, '{"type":"status","online":true}', { qos: 1 });
    for (let n = 0; n < 20; n++) void online();
    for (let n = 0; n < 40; n++) { await online(); await pause(50); }
    for (let n = 0; n < 40; n++) void online(); // jetzt ist auch die Grenze des Brokers erreicht
    if (name === "letzter-wille") { await online(); c.stream.destroy(); } else await c.publishAsync(topic, offline, { qos: 1 });
    await pause(300);
    await vi.waitFor(() => expect(String(waiting.at(-1)?.[1])).toBe(offline), 5000);
    expect(waiting.length).toBeGreaterThan(51);
    for (const a of waiting) real(...a);
    expect(got.at(-1)).toBe(`${name}/status=${offline}`);
    expect(got.length).toBeLessThanOrEqual(1 + 50 + 1); // davor der gespeicherte Status des anderen
    expect(dropped).toEqual([`${name}/status`]);
    await l.close();
    await c.endAsync(true).catch(() => {});
  }
}, 20_000);

it("lässt wiederholte Abmeldungen nur im Rahmen der Grenze durch", async () => {
  const b = await running();
  const { l, got, dropped } = link(foreign(b));
  await up(l);
  const server = await connect(b, b.endpoint()!.username, b.endpoint()!.password); // für ihn gilt keine Grenze des Brokers
  await Promise.all(Array.from({ length: 200 }, () => server.publishAsync(T("decke/status"), '{"online":false}', { qos: 1 })));
  await vi.waitFor(() => expect(dropped.length).toBeGreaterThan(0));
  await pause(100);
  expect(got.length).toBeLessThan(200);
});

it("wirft nie: ohne Verbindung, bei unbrauchbarem Inhalt, bei Fehlern in Zuhörern", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const b = await running();
  const l = new MqttLink(b, { retryMs: [50] });
  links.push(l);
  l.onChange(() => { throw new Error("Zuhörer"); });
  l.onMessage(() => { throw new Error("Zuhörer"); });
  const got: string[] = [];
  l.onMessage((_t, p) => got.push(p.toString()));
  l.publish(T("decke/config"), { zu: "früh" }, { retain: true });
  await up(l);
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  l.publish(T("decke/config"), circular);
  const cam = await connect(b, "decke", b.add("decke", "vision").password);
  const read = vi.fn();
  cam.on("message", read);
  await cam.subscribeAsync(T("decke/#"));
  cam.publish(T("decke/report"), "a");
  cam.publish(T("decke/report"), "b");
  await vi.waitFor(() => expect(got).toEqual(["a", "b"]));
  expect(read).not.toHaveBeenCalled(); // die frühe Nachricht ist verworfen, nicht aufgehoben
  await l.close();
  l.publish(T("decke/config"), {});
  expect(l.connected).toBe(false);
});

it("verwirft zu große und zu viele Meldungen", async () => {
  const b = await running();
  const { l, got } = link(foreign(b));
  await up(l);
  const { username, password } = b.endpoint()!;
  const sender = await connect(b, username, password); // für ihn gelten die Grenzen für Geräte nicht
  sender.publish(T("a/status"), "x".repeat(64 * 1024 + 1));
  sender.publish(T("a/status"), "x".repeat(64 * 1024));
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0]).toHaveLength("a/status=".length + 64 * 1024);
  got.length = 0;
  await pause(1000);
  for (let n = 0; n < 300; n++) sender.publish(T("a/report"), String(n));
  sender.publish(T("b/report"), "anderes Thema");
  await vi.waitFor(() => expect(got).toContain("b/report=anderes Thema"));
  const flood = got.filter((g) => g.startsWith("a/")).length;
  expect(flood).toBeGreaterThanOrEqual(50);
  expect(flood).toBeLessThanOrEqual(100); // die Sekunde darf mittendrin wechseln
  await pause(1100);
  sender.publish(T("a/report"), "später");
  await vi.waitFor(() => expect(got).toContain("a/report=später"));
});

it("unbrauchbare Adresse: Meldung statt Absturz, Zugangsdaten bleiben verborgen", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const [url, shown] of [
    ["quatsch", ""], ["mqtt://", ""], ["http://10.0.0.1", ""], ["ws://10.0.0.1", ""], ["mqtt://10.0.0.1:99999", ""],
    ["mqtt://ich:geheim@10.0.0.1:1884", "mqtt://10.0.0.1:1884"], ["mqtt://ich@10.0.0.1", "mqtt://10.0.0.1"],
    ["mqtt://ich:geh#eim@10.0.0.1", ""], ["mqtt://ich:18/geheim@10.0.0.1", ""], ["mqtt://10.0.0.1?password=geheim", ""],
  ] as const) {
    const log = vi.fn();
    const { l } = link({ url }, { log });
    const view = l.external()!;
    expect([url, view]).toEqual([url, { url: shown, connected: false, problem: expect.any(String) }]);
    expect(JSON.stringify([view, log.mock.calls])).not.toMatch(/geheim|geh#|ich[:@]/);
    expect(log).toHaveBeenCalledTimes(1);
  }
  expect(link({ url: "mqtt://127.0.0.1:9", password: "x" }).l.external()!.problem).toMatch(/MQTT_USER/);
});

it("fremder Broker: Zustand abrufbar, Ausfall und Wiederkehr je einmal im Verlauf", async () => {
  const b = await running(), { port } = b.view(), log = vi.fn();
  const { l } = link(foreign(b), { log, downMs: 300 });
  await up(l);
  expect(l.external()).toEqual({ url: `mqtt://127.0.0.1:${port}`, connected: true });
  await b.close();
  await vi.waitFor(() => expect(l.external()).toEqual({ url: `mqtt://127.0.0.1:${port}`, connected: false, problem: expect.stringMatching(/nicht erreichbar/) }));
  expect(log).not.toHaveBeenCalled(); // ein kurzer Aussetzer ist keinen Eintrag wert
  await pause(700);
  expect(log.mock.calls).toEqual([[expect.stringMatching(/nicht erreichbar/), false]]);

  const again = broker();
  await again.configure({ mode: "local", port });
  await vi.waitFor(() => expect(l.external()!.problem).toMatch(/Name oder Passwort/)); // jeder Start hat ein neues Passwort
  expect(log).toHaveBeenCalledTimes(1);
  expect(link(b).l.external()).toBeUndefined();
}, 20_000);

it("fremder Broker, der wiederkommt: ein Eintrag; verweigerte Themen werden genannt", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "openstellwerk-link-")), "mqtt.json");
  const b = await running({ file }), { port } = b.view(), log = vi.fn();
  const { password } = b.add("decke", "vision");
  await vi.waitFor(() => expect(readFileSync(file, "utf8")).toContain("decke"));
  await b.close();
  const { l } = link({ url: `mqtt://127.0.0.1:${port}`, username: "decke", password }, { log, downMs: 50 });
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
  await broker({ file }).ready;
  await up(l);
  await vi.waitFor(() => expect(log.mock.calls[1]).toEqual([expect.stringMatching(/steht wieder/), true]));
  await vi.waitFor(() => expect(l.external()).toMatchObject({ connected: true, problem: expect.stringMatching(/Themen/) })); // ein Gerätezugang darf nicht alles lesen
});

it("übersteht Gegenstellen, die kein MQTT sprechen, und schließt trotzdem gleich", async () => {
  for (const answer of ["HTTP/1.1 400 Bad Request\r\n\r\n", undefined]) {
    const server = net.createServer((s) => { s.on("error", () => {}); if (answer) s.write(answer); }).listen(0, "127.0.0.1");
    servers.push(server);
    await new Promise((r) => server.once("listening", r));
    const { l } = link({ url: `mqtt://127.0.0.1:${(server.address() as net.AddressInfo).port}` }, { connectMs: 200 });
    await vi.waitFor(() => expect(l.external()!.problem).toBeTruthy(), 3000);
    const t = performance.now();
    await l.close();
    expect(performance.now() - t).toBeLessThan(700);
    await pause(150);
    expect(l.connected).toBe(false);
  }
});

it("ohne eingeschalteten Broker lädt der Server das Paket mqtt nicht, aedes nie", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "openstellwerk-laden-")), "laden.mjs");
  const at = (name: string) => JSON.stringify(new URL(name, import.meta.url).href);
  writeFileSync(file, `import { createRequire } from "node:module";
import { MqttBroker } from ${at("./mqtt-broker.ts")};
import { MqttLink } from ${at("./mqtt-link.ts")};
const loaded = () => ["mqtt", "aedes"].filter((p) => Object.keys(createRequire(import.meta.url).cache).some((f) => f.includes("/node_modules/" + p + "/")));
const b = new MqttBroker({ addresses: () => [] }), l = new MqttLink(b);
await b.ready;
await new Promise((r) => setTimeout(r, 300));
const off = loaded();
await b.configure({ mode: "local", port: ${await freePort()} });
while (!l.connected) await new Promise((r) => setTimeout(r, 20));
console.log(JSON.stringify([off, loaded()]));
await l.close(); await b.close();`);
  const out = execFileSync(process.execPath, ["--import", "tsx", file], { cwd: import.meta.dirname, encoding: "utf8", timeout: 20_000 });
  expect(JSON.parse(out)).toEqual([[], ["mqtt"]]);
}, 30_000);

it("Broker trennt gleich nach der Anmeldung: Pausen wachsen, Ausfall und Wiederkehr stehen je einmal im Verlauf", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const at: number[] = [], log = vi.fn();
  let hold = false;
  const server = net.createServer((s) => {
    at.push(performance.now());
    s.on("error", () => {});
    s.once("data", () => { s.write(Buffer.from([0x20, 2, 0, 0])); if (!hold) setTimeout(() => s.destroy(), 20); }); // angenommen
  }).listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  const { l, changes } = link({ url: `mqtt://127.0.0.1:${(server.address() as net.AddressInfo).port}` }, { log, retryMs: [50, 200, 400, 600], stableMs: 300, downMs: 500 });
  await vi.waitFor(() => expect(at.length).toBeGreaterThanOrEqual(6), 8000);
  const gaps = at.slice(1).map((t, n) => t - at[n]!);
  for (const [n, least] of [50, 200, 400, 600, 600].entries()) expect(gaps[n]).toBeGreaterThan(least - 5);
  expect(changes.slice(0, 4)).toEqual([true, false, true, false]); // angenommen war sie jedes Mal
  expect(log.mock.calls).toEqual([[expect.stringMatching(/beendet/), false]]);
  hold = true;
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2), 4000);
  expect(log.mock.calls[1]).toEqual([expect.stringMatching(/steht wieder/), true]);
  expect(l.connected).toBe(true);
}, 20_000);

it("verwirft eigene Nachrichten über 200 kB, bevor der Broker deshalb trennt, und meldet es je Thema einmal", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const b = await running(), log = vi.fn();
  const cam = await connect(b, "decke", b.add("decke", "vision").password);
  const { l, changes } = link(b, { log });
  await up(l);
  const read: number[] = [];
  cam.on("message", (_t, p) => read.push(p.length));
  await cam.subscribeAsync(T("decke/#"));
  const text = (bytes: number) => ({ t: "ä".repeat((bytes - 8) / 2) }); // {"t":""} hat 8 Bytes, ä zwei
  for (let n = 0; n < 3; n++) l.publish(T("decke/config"), text(200 * 1024 + 2), { qos: 1 });
  l.publish(T("decke/drive"), text(200 * 1024 + 2));
  l.publish(T("decke/config"), text(200 * 1024), { qos: 1 });
  await vi.waitFor(() => expect(read).toEqual([200 * 1024]));
  expect(log.mock.calls).toEqual([[expect.stringMatching(/decke\/config.*200 kB/), false], [expect.stringMatching(/decke\/drive.*200 kB/), false]]);
  expect(changes).toEqual([true]);
});
