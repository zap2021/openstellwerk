import type { AddressInfo } from "node:net";
import { expect, it, onTestFinished } from "vitest";
import { Z21Simulator } from "@openstellwerk/simulator";
import type { Layout } from "@openstellwerk/protocol";
import { SignalBox } from "./layout.js";
import { Station } from "./station.js";

/* Schaltbefehle, die in der Pause zwischen zwei Befehlen warten, während sich an Fahrstraße oder Verbindung etwas ändert. */

const GAP = 120;
const fb = (input: number) => ({ bus: "rbus" as const, module: 1, input });
const signal = (id: string, x: number, address: number) => ({ id, x, y: 0, kind: "signal" as const, rot: 0 as const, signalMode: "ext" as const, address, aspects: [{ name: "Hp0", value: 0 }, { name: "Hp1", value: 16 }] });
const diagram: Layout = {
  cols: 10, rows: 5,
  tiles: [
    { id: "w1", x: 0, y: 0, kind: "turnoutRight", rot: 0, address: 11 }, signal("s1", 1, 5),
    { id: "w9", x: 5, y: 0, kind: "turnoutRight", rot: 0, address: 19 },
    { id: "g1", x: 3, y: 0, kind: "straight", rot: 0, feedback: fb(1) }, { id: "g2", x: 4, y: 0, kind: "straight", rot: 0, feedback: fb(2) },
  ],
  blocks: [{ id: "b1", name: "Gleis 1", tileIds: ["g1"] }, { id: "b2", name: "Gleis 2", tileIds: ["g2"] }],
  routes: [{ id: "r1", name: "1 nach 2", from: "b1", to: "b2", signal: "s1", steps: [{ tileId: "w1", state: 1 }, { tileId: "s1", state: 1 }] }],
};
const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`Bedingung nicht erfüllt: ${cond}`); await new Promise((r) => setTimeout(r, 5)); }
};

async function setup() {
  const sim = new Z21Simulator(), station = new Station();
  await sim.listen(0, "127.0.0.1");
  const box = new SignalBox(station, undefined, GAP);
  box.save(diagram);
  const connect = () => station.connect("127.0.0.1", (sim.socket.address() as AddressInfo).port);
  await connect();
  station.setPower(true);
  await until(() => station.powered && station.snapshot().rmbus.some((m) => m.module === 1));
  await box.setTile("w1", 0); // die Weiche liegt für r1 falsch, die Warteschlange ist danach leer
  await until(() => station.snapshot().turnouts[11] !== undefined);
  await new Promise((r) => setTimeout(r, 1100)); // „eben erst geschaltet“ ist vorbei
  const sent: string[] = [];
  const turnout = station.setTurnout.bind(station), ext = station.setExtAccessory.bind(station);
  station.setTurnout = (a, o) => { sent.push(`turnout:${a}=${o}`); turnout(a, o); };
  station.setExtAccessory = (a, v) => { sent.push(`ext:${a}=${v}`); ext(a, v); };
  onTestFinished(() => { station.client.disconnect(); sim.close(); });
  return { sim, station, box, sent, connect };
}

it("ein wartendes „Fahrt“ von Hand geht nicht mehr hinaus, wenn die Fahrstraße das Signal verriegelt", async () => {
  const { box, sent } = await setup();
  void box.setTile("w9", 1); // die Pause danach
  void box.setTile("s1", 1); // wartet
  box.requestRoute("r1");
  await until(() => sent.includes("ext:5=16"));
  expect(sent.indexOf("turnout:11=1")).toBeGreaterThan(0);
  expect(sent.indexOf("ext:5=16")).toBeGreaterThan(sent.indexOf("turnout:11=1"));
  await until(() => box.routeStates()[0]?.status === "set");
});

it("ein wartendes „Halt“ von Hand geht nicht verloren, wenn die Fahrstraße das Signal verriegelt", async () => {
  const { box, sent } = await setup();
  await box.setTile("s1", 1);
  void box.setTile("w9", 1);
  void box.setTile("s1", 0);
  box.requestRoute("r1");
  await until(() => sent.includes("turnout:11=1"));
  expect(sent.indexOf("ext:5=0")).toBeGreaterThan(0);
  expect(sent.indexOf("ext:5=0")).toBeLessThan(sent.indexOf("turnout:11=1"));
  await until(() => sent.at(-1) === "ext:5=16"); // am Ende doch Fahrt, wenn alles liegt
});

it("holt ein Halt nach dem Verbinden nach, das der Abbruch verschluckt hat", async () => {
  const { sim, station, box, sent, connect } = await setup();
  box.requestRoute("r1");
  await until(() => sent.includes("ext:5=16") && box.routeStates()[0]?.status === "set");
  await new Promise((r) => setTimeout(r, 2 * GAP));
  let cut = false; // die Verbindung reißt, sobald das Halt wartet
  station.on("state", () => { if (!cut && box.routeStates()[0]?.status === "running") { cut = true; station.client.disconnect(); } });
  void box.setTile("w9", 1);
  sim.extras.setRmBus(1, 1, true); // Zug fährt an: b1 ist besetzt
  sim.extras.setRmBus(1, 2, true);
  await until(() => !station.client.connected);
  await new Promise((r) => setTimeout(r, 2 * GAP));
  expect(sent).not.toContain("ext:5=0");
  sent.length = 0;
  await connect();
  await until(() => sent.includes("ext:5=0"));
  expect(sent).not.toContain("ext:5=16");
});

it("ein Befehl für die alte Zentrale erreicht die neue nicht", async () => {
  const { box, sent, connect } = await setup();
  void box.setTile("w9", 1);
  const waiting = box.setTile("w1", 1);
  const [result] = await Promise.all([waiting.then(() => "gesendet", (e: Error) => e.message), connect()]);
  expect(result).toMatch(/Verbindung/);
  expect(sent).not.toContain("turnout:11=1");
});
