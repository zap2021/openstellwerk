import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
