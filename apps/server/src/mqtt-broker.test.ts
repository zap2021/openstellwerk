import { mkdtempSync, readFileSync, statSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import mqtt, { type IClientOptions, type MqttClient } from "mqtt";
import { afterEach, expect, it, vi } from "vitest";
import { JsonFile } from "./json-file.js";
import { MqttBroker, registerMqttRoutes } from "./mqtt-broker.js";

const open: MqttBroker[] = [];
const clients: MqttClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.endAsync(true).catch(() => {});
  for (const b of open.splice(0)) await b.close();
});

const freePort = () => new Promise<number>((resolve) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); }); });
function broker(o: { file?: string; log?: (text: string, ok: boolean) => void } = {}) {
  const b = new MqttBroker({ host: "127.0.0.1", addresses: () => [], ...o });
  open.push(b);
  return b;
}
async function running() {
  const b = broker();
  const port = await freePort();
  await b.configure({ enabled: true, port });
  expect(b.view().running).toBe(true);
  return { b, port };
}
function connect(port: number, username?: string, password?: string, o: IClientOptions = {}): Promise<MqttClient> {
  const c = mqtt.connect({ host: "127.0.0.1", port, username, password, reconnectPeriod: 0, connectTimeout: 3000, ...o });
  clients.push(c);
  return new Promise((resolve, reject) => { c.once("connect", () => resolve(c)); c.once("error", reject); c.once("close", () => reject(new Error("closed"))); });
}
const inbox = (c: MqttClient) => { const got: string[] = []; c.on("message", (t, p) => got.push(`${t}=${p.toString()}`)); return got; };
const pause = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const device = (b: MqttBroker, name: string) => b.view().devices.find((d) => d.name === name)!;

it("ist aus, bis man ihn einschaltet, und lässt sich wieder ausschalten", async () => {
  const b = broker();
  await b.ready;
  expect(b.view()).toMatchObject({ enabled: false, port: 1883, running: false, devices: [] });
  const port = await freePort();
  await b.configure({ enabled: true, port });
  const { password } = b.add("schranke");
  const c = await connect(port, "schranke", password);
  const closed = new Promise<void>((r) => c.once("close", () => r()));
  await b.configure({ enabled: false });
  await closed;
  expect(b.view()).toMatchObject({ enabled: false, running: false });
  expect(device(b, "schranke").online).toBe(false);
  await expect(connect(port, "schranke", password)).rejects.toThrow();
});

it("lässt nur bekannte Geräte mit richtigem Passwort herein und merkt sich die letzte Abweisung", async () => {
  const { b, port } = await running();
  const { password } = b.add("schranke");
  await expect(connect(port)).rejects.toThrow();
  await expect(connect(port, "schranke", "falsch")).rejects.toThrow(/authorized|password/i);
  await expect(connect(port, "fremd", password)).rejects.toThrow();
  expect(b.view().denied).toMatchObject({ name: "fremd", address: "127.0.0.1" });
  await connect(port, "schranke", password);
  await vi.waitFor(() => expect(device(b, "schranke")).toMatchObject({ online: true, address: "127.0.0.1" }));
});

it.each([4, 5] as const)("hält Geräte in ihren eigenen Themen, ohne sie zu trennen (MQTT %i)", async (protocolVersion) => {
  const { b, port } = await running();
  const a = await connect(port, "a", b.add("a").password, { protocolVersion });
  const c = await connect(port, "c", b.add("c").password, { protocolVersion });
  const gotA = inbox(a), gotC = inbox(c);
  await a.subscribeAsync("a/#");
  for (const t of ["#", "+/x", "c/#", "ab/#", "$SYS/#", "$refused"]) await c.subscribeAsync(t).catch(() => {});
  await c.subscribeAsync("c/#");
  await a.publishAsync("a/x", "1", { qos: 1 });
  await a.publishAsync("c/x", "böse", { qos: 1 }).catch(() => {});
  await a.publishAsync("homeassistant/sensor/a", "2", { retain: true });
  await a.publishAsync("a/y", "3", { qos: 1 });
  await vi.waitFor(() => expect(gotA).toEqual(["a/x=1", "a/y=3"]));
  await pause();
  expect(gotC).toEqual([]);
  expect(a.connected && c.connected).toBe(true);
  expect(device(b, "a")).toMatchObject({ last: { topic: "a/y" }, refused: { topic: "homeassistant/sensor/a" } });
  expect(device(b, "c").refused?.topic).toBe("$refused");
});

it("gleiche Kennung bei zwei Geräten: Keines wirft das andere hinaus", async () => {
  const { b, port } = await running();
  const a = await connect(port, "a", b.add("a").password, { clientId: "ESP" });
  const c = await connect(port, "c", b.add("c").password, { clientId: "ESP" });
  await pause();
  expect(a.connected && c.connected).toBe(true);
});

it.each([4, 5] as const)("liefert Verpasstes nicht nach, gemerkte Meldungen schon (MQTT %i)", async (protocolVersion) => {
  const { b, port } = await running();
  const { password } = b.add("a");
  const session: IClientOptions = { clean: false, clientId: "esp", protocolVersion, ...(protocolVersion === 5 ? { properties: { sessionExpiryInterval: 3600 } } : {}) };
  const first = await connect(port, "a", password, session);
  await first.subscribeAsync("a/#", { qos: 1 });
  await first.endAsync();
  const other = await connect(port, "a", password);
  await other.publishAsync("a/auf", "1", { qos: 1 });
  await other.publishAsync("a/stand", "zu", { qos: 1, retain: true });
  const again = await connect(port, "a", password, session);
  const got = inbox(again);
  await pause();
  expect(got).toEqual([]);
  await again.subscribeAsync("a/#");
  await vi.waitFor(() => expect(got).toEqual(["a/stand=zu"]));
});

it("letzter Wille: im eigenen Thema kommt er an, in einem fremden nicht", async () => {
  const { b, port } = await running();
  const { password } = b.add("a");
  const watch = await connect(port, "a", password);
  const other = await connect(port, "c", b.add("c").password);
  const got = inbox(watch), foreign = inbox(other);
  await watch.subscribeAsync("a/#");
  await other.subscribeAsync("c/#");
  for (const topic of ["a/status", "c/status"]) (await connect(port, "a", password, { will: { topic, payload: Buffer.from("weg"), qos: 0, retain: false } })).stream.destroy();
  await vi.waitFor(() => expect(got).toEqual(["a/status=weg"]));
  await pause();
  expect(foreign).toEqual([]);
  expect(device(b, "a").refused?.topic).toBe("c/status");
});

it("begrenzt Paketgröße und gemerkte Themen", async () => {
  const { b, port } = await running();
  const { password } = b.add("a");
  const big = await connect(port, "a", password);
  const closed = new Promise<void>((r) => big.once("close", () => r()));
  big.publish("a/x", Buffer.alloc(20_000));
  await closed;
  const c = await connect(port, "a", password);
  for (let n = 0; n < 101; n++) await c.publishAsync(`a/${n}`, "1", { retain: true, qos: 1 });
  expect(device(b, "a").refused?.topic).toBe("a/100");
  await c.publishAsync("a/0", "", { retain: true, qos: 1 }); // löschen macht Platz
  await c.publishAsync("a/neu", "1", { retain: true, qos: 1 });
  expect(device(b, "a").refused?.topic).toBe("a/100");
  const got = inbox(c);
  await c.subscribeAsync("a/#");
  await vi.waitFor(() => expect(got).toHaveLength(100));
  expect(got).toContain("a/neu=1");
});

it("neues Passwort und Löschen trennen das Gerät sofort", async () => {
  const { b, port } = await running();
  const { password } = b.add("a");
  const c = await connect(port, "a", password);
  let closed = new Promise<void>((r) => c.once("close", () => r()));
  const next = b.renew("a").password;
  await closed;
  await expect(connect(port, "a", password)).rejects.toThrow();
  const d = await connect(port, "a", next);
  closed = new Promise<void>((r) => d.once("close", () => r()));
  b.remove("a");
  await closed;
  expect(b.view().devices).toEqual([]);
  await expect(connect(port, "a", next)).rejects.toThrow();
});

it("nach dem Löschen sieht ein neues Gerät gleichen Namens keine alten Meldungen", async () => {
  const { b, port } = await running();
  const c = await connect(port, "a", b.add("a").password);
  await c.publishAsync("a/alt", "1", { retain: true, qos: 1 });
  b.remove("a");
  const d = await connect(port, "a", b.add("a").password);
  const got = inbox(d);
  await d.subscribeAsync("a/#");
  await pause();
  expect(got).toEqual([]);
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
  const c = await connect(port, "a", b.add("a").password);
  expect(c.connected).toBe(true);
  const closed = new Promise<void>((r) => silent.once("close", () => r()));
  await b.configure({ enabled: false });
  await closed;
});

it("belegter Port: Meldung statt Absturz, danach geht es mit einem anderen", async () => {
  const log = vi.fn();
  const taken = net.createServer();
  const port = await new Promise<number>((r) => taken.listen(0, "127.0.0.1", () => r((taken.address() as net.AddressInfo).port)));
  const b = broker({ log });
  await b.configure({ enabled: true, port });
  expect(b.view()).toMatchObject({ enabled: true, running: false, problem: expect.stringMatching(/belegt/) });
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/belegt/), false);
  taken.close();
  await b.configure({ port: await freePort() });
  expect(b.view().running).toBe(true);
  expect(b.view().problem).toBeUndefined();
});

it.each(["", "Schranke", "a/b", "a+", "a#", "$sys", "ä", "x".repeat(33), 5, undefined])("lehnt den Namen %j ab", (name) => {
  expect(() => broker().add(name)).toThrow(/Name/);
});
it("lehnt doppelte Namen und unbrauchbare Ports ab, ohne etwas zu ändern", async () => {
  const b = broker();
  b.add("a");
  expect(() => b.add("a")).toThrow(/schon/);
  for (const port of [80, 65536, "x", 1883.5]) await expect(b.configure({ port })).rejects.toThrow(/Port/);
  await expect(b.configure({ enabled: "ja" })).rejects.toThrow();
  expect(b.view()).toMatchObject({ enabled: false, port: 1883 });
});

it("speichert ohne Klartext und nur für den Dienst lesbar; startet beim nächsten Mal von selbst", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "mqtt-")), "mqtt.json");
  const port = await freePort();
  const b = broker({ file });
  const { password } = b.add("schranke");
  await b.configure({ enabled: true, port });
  JsonFile.flushPending();
  expect(readFileSync(file, "utf8")).not.toContain(password);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  await b.close();
  const again = broker({ file });
  await again.ready;
  expect((await connect(port, "schranke", password)).connected).toBe(true);
  expect(JSON.stringify(again.view())).not.toMatch(/hash|sha256/);
});

it("Sicherung: prüft streng, bevor etwas ersetzt wird, und trennt danach alle", async () => {
  const { b, port } = await running();
  const { password } = b.add("a");
  const saved = b.export();
  for (const bad of [null, {}, { ...saved, port: 1 }, { ...saved, devices: [{ name: "A", hash: "x" }] }, { ...saved, devices: [...saved.devices, ...saved.devices] }, { ...saved, devices: [{ name: "b", hash: "klartext" }] }]) expect(() => MqttBroker.parse(bad)).toThrow();
  b.remove("a");
  b.add("c");
  await b.replaceAll(MqttBroker.parse(JSON.parse(JSON.stringify(saved))));
  expect(b.view().devices.map((d) => d.name)).toEqual(["a"]);
  expect((await connect(port, "a", password)).connected).toBe(true);
});

it("REST: anlegen zeigt das Passwort genau einmal", async () => {
  const app = Fastify();
  const b = broker();
  registerMqttRoutes(app, b);
  const made = await app.inject({ method: "POST", url: "/api/mqtt/devices", payload: { name: "schranke" } });
  expect(made.json()).toEqual({ name: "schranke", password: expect.stringMatching(/^[\w-]{24}$/) });
  expect((await app.inject({ url: "/api/mqtt" })).body).not.toContain(made.json().password);
  expect((await app.inject({ method: "POST", url: "/api/mqtt/devices", payload: { name: "schranke" } })).statusCode).toBe(400);
  expect((await app.inject({ method: "POST", url: "/api/mqtt/devices/schranke/password" })).json().password).not.toBe(made.json().password);
  expect((await app.inject({ method: "DELETE", url: "/api/mqtt/devices/schranke" })).statusCode).toBe(200);
  expect((await app.inject({ method: "DELETE", url: "/api/mqtt/devices/schranke" })).statusCode).toBe(404);
  const port = await freePort();
  expect((await app.inject({ method: "PUT", url: "/api/mqtt", payload: { enabled: true, port } })).json()).toMatchObject({ running: true, port });
  await app.close();
});
