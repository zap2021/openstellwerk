import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cmd } from "@openstellwerk/protocol";
import { Z21Simulator } from "@openstellwerk/simulator";
import { Station, type OperatorCommand } from "./station.js";

/** Halt und Gleisspannung für Loks, die der Server selbst fährt (Fahrautomat, Einmessen, Rampe). */
const sim = new Z21Simulator();
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
};
const PORT = 21590;
const station = new Station();
const speed = (a: number) => station.snapshot().locos.find((l) => l.address === a)?.speed;
/** Fahrstufe in der Zentrale, unabhängig von unserer Verbindung */
const other = new Station();
const real = async (a: number) => (await other.getLoco(a))?.speed;

beforeAll(async () => { await sim.listen(PORT, "127.0.0.1"); await other.connect("127.0.0.1", PORT); });
afterAll(() => { station.client.disconnect(); other.client.disconnect(); sim.close(); });
beforeEach(async () => {
  if (!station.client.connected) await station.connect("127.0.0.1", PORT);
  station.setPower(true);
  await until(() => station.snapshot().power === "on");
});

describe("driveDirect", () => {
  it("lehnt Fahrstufen über 0 bei Nothalt und ausgeschalteter Spannung ab, Halt nicht", async () => {
    for (const off of [() => station.emergencyStop(), () => station.setPower(false)]) {
      off();
      await until(() => station.powered === false);
      expect(() => station.driveDirect(3, 40, true)).toThrow(/Gleisspannung/);
      expect(() => station.driveDirect(3, 0, true)).not.toThrow();
      station.setPower(true);
      await until(() => station.powered);
      expect(await real(3)).toBe(0);
    }
  });
});

describe("Bedienung", () => {
  it("meldet Fahren, Stopp und Nothalt an die Automatik", () => {
    const seen: OperatorCommand[] = [];
    const on = (c: OperatorCommand) => seen.push(c);
    station.on("operator", on);
    station.drive(5, 10, true); station.stopLoco(5, true); station.locoEStop(5); station.emergencyStop();
    station.off("operator", on);
    expect(seen).toEqual([{ address: 5, kind: "drive", speed: 10, forward: true }, { address: 5, kind: "stop" }, { address: 5, kind: "estop" }, { kind: "estop" }]);
  });
});

describe("Trennen und Beenden", () => {
  it("hält alle selbst gefahrenen Loks an, auch mitten in einer Bremsrampe, und lässt fremde fahren", async () => {
    station.driveDirect(11, 50, false);
    station.garage.upsert(12, { inertia: "gueter" });
    station.drive(12, 90, true);
    station.driveDirect(12, 90, true);
    await until(() => speed(12) === 90 && speed(11) === 50);
    station.drive(12, 0, true); // bremst langsam
    other.drive(13, 30, true);
    await until(() => speed(13) === 30);
    await station.haltDriven();
    station.client.disconnect();
    expect(await real(11)).toBe(0);
    expect(await real(12)).toBe(0);
    expect(await real(13)).toBe(30);
    await new Promise((r) => setTimeout(r, 600));
    expect(await real(12)).toBe(0); // keine Rampe sendet nach
  });

  it("schickt die letzten Befehle auch ab, wenn unmittelbar danach getrennt wird", async () => {
    station.driveDirect(14, 60, true);
    await until(() => speed(14) === 60);
    station.driveDirect(14, 0, true);
    station.client.disconnect();
    await new Promise((r) => setTimeout(r, 100));
    expect(await real(14)).toBe(0);
  });

  it("hält nach einem Verbindungsverlust beim Wiederverbinden an, was der Server zuletzt führte", async () => {
    station.driveDirect(15, 60, true);
    station.driveDirect(16, 20, true);
    station.drivesItself = (a) => a === 15;
    await until(() => speed(15) === 60);
    station.client.disconnect(); // ohne vorherigen Halt, wie beim Ausfall
    station.drivesItself = () => false;
    expect(await real(15)).toBe(60);
    await station.connect("127.0.0.1", PORT);
    await until(() => station.snapshot().hw !== undefined);
    expect(await real(15)).toBe(0);
    expect(await real(16)).toBe(20); // vom Bediener gefahren: bleibt
  });
});

describe("Zuverlässigkeit", () => {
  it("wiederholt einen verlorenen Halt, aber nicht gegen neue Fahrt von anderer Hand", async () => {
    const send = station.client.send.bind(station.client);
    station.driveDirect(21, 50, true);
    await until(() => speed(21) === 50);
    let lost = 0;
    station.client.send = (b: Buffer) => { if (b[4] === 0xe4 && lost < 2) { lost++; return; } send(b); };
    station.driveDirect(21, 0, true);
    await until(() => speed(21) === 0);
    expect(lost).toBe(2);
    station.client.send = send;
    station.driveDirect(21, 20, true); await until(() => speed(21) === 20);
    station.driveDirect(21, 0, true); await until(() => speed(21) === 0);
    other.drive(21, 45, true);
    await new Promise((r) => setTimeout(r, 1000));
    expect(await real(21)).toBe(45);
  });
  it("setzt ohne Gleisspannung jede Lok auf 0, auch eine unbekannte und eine vom Handregler", async () => {
    station.garage.upsert(22, { source: "manual" });
    station.client.disconnect();
    other.drive(22, 70, true);
    await station.connect("127.0.0.1", PORT);
    await until(() => speed(22) === 70); // aus der Garage abgefragt
    station.setPower(false);
    await until(() => !station.powered);
    await until(() => speed(22) === 0);
    other.client.send(cmd.setLocoDrive(23, 60, true));
    await until(() => speed(23) === 0);
  });
  it("abonniert nach einem Neustart der Zentrale neu", async () => {
    station.client.disconnect();
    station.client.keepaliveMs = 100;
    await station.connect("127.0.0.1", PORT);
    let resync = 0;
    station.on("resync", () => { resync++; });
    await new Promise((r) => setTimeout(r, 300));
    expect(resync).toBe(0);
    for (const c of (sim as unknown as { clients: Map<string, { flags: number }> }).clients.values()) c.flags = 0;
    await until(() => resync === 1);
    other.client.setFlags(other.client.flags);
    station.client.keepaliveMs = 20_000;
  });
  it("verträgt ein verstümmeltes Telegramm und verbindet auch über einen Namen", async () => {
    station.client.disconnect();
    await station.connect("localhost", PORT);
    expect(station.client.connected).toBe(true);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const to = (station.client as unknown as { socket: { address(): { port: number } } }).socket.address().port;
    sim.socket.send(Buffer.from([7, 0, 0x40, 0, 0x63, 0x21, 0x42]), to, "127.0.0.1");
    await until(() => log.mock.calls.length > 0);
    log.mockRestore();
    expect(station.client.connected).toBe(true);
  });
});
