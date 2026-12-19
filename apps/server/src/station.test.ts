import { afterAll, beforeAll, expect, it } from "vitest";
import { Z21Simulator } from "@openstellwerk/simulator";
import { cmd } from "@openstellwerk/protocol";
import { Station } from "./station.js";

const sim = new Z21Simulator();
const station = new Station();

beforeAll(() => sim.listen(21555, "127.0.0.1"));
afterAll(() => { station.client.disconnect(); sim.close(); });

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 50 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
};

it("connects and reads hardware info", async () => {
  await station.connect("127.0.0.1", 21555);
  await until(() => !!station.snapshot().hw);
  expect(station.snapshot().hw).toMatchObject({ hwName: "Z21 XL", fwVersion: "1.43", kind: "z21" });
});

it("switches track power and receives the broadcast", async () => {
  station.setPower(true);
  await until(() => station.snapshot().power === "on");
  station.emergencyStop();
  await until(() => station.snapshot().power === "emergencyStop");
});

it("drives a loco and tracks its state", async () => {
  station.setPower(true);
  await until(() => station.snapshot().power === "on");
  station.drive(1000, 57, false);
  await until(() => station.snapshot().locos.some((l) => l.address === 1000 && l.speed === 57 && !l.forward));
  station.setFunction(1000, 2, "on");
  await until(() => !!station.snapshot().locos.find((l) => l.address === 1000)?.functions[2]);
});

it("reads and writes CVs on the programming track", async () => {
  station.setPower(true);
  expect(await station.readCv(29)).toBe(6);
  await station.writeCv(3, 12);
  expect(await station.readCv(3)).toBe(12);
});

it("switches turnouts (1-based addresses)", async () => {
  station.setTurnout(5, 1);
  await until(() => station.snapshot().turnouts[5] === "p1");
});

it("only delivers RailCom data after the monitor is enabled", async () => {
  station.setPower(true);
  station.drive(77, 40, true);
  await until(() => station.snapshot().locos.some((l) => l.address === 77));
  expect(station.snapshot().railcom).toHaveLength(0);
  station.setMonitors({ railcom: true });
  station.pollRailCom(77);
  await until(() => station.snapshot().railcom.some((r) => r.address === 77));
  const r = station.snapshot().railcom.find((x) => x.address === 77)!;
  expect(r.speed).toBe(40);
  expect(r.qos).toBe(90);
});

it("logs LocoNet traffic with decoded opcodes and sends raw messages", async () => {
  const lines: { text: string; opcode: string; ok: boolean }[] = [];
  station.on("loconet", (l) => lines.push({ text: l.decoded.text, opcode: l.decoded.opcode, ok: l.decoded.checksumOk }));
  station.setMonitors({ loconet: true });
  station.setPower(false);
  await until(() => lines.some((l) => l.opcode === "OPC_GPOFF"));
  station.setTurnout(12, 1);
  await until(() => lines.some((l) => l.opcode === "OPC_SW_REQ" && l.text.startsWith("turnout 12 ")));
  expect(lines.every((l) => l.ok)).toBe(true);
  expect(() => station.sendLocoNet([0x10])).toThrow();
  expect(() => station.sendLocoNet([0x83, 0x90])).toThrow();
});

it("tracks LocoNet and CAN detectors, including polling", async () => {
  sim.setLocoNetOccupancy(5, true, 1000);
  sim.setCanOccupancy(0xd001, 2, true, [{ address: 3 }, { address: 1000, backward: true }, { address: 12 }]);
  station.setMonitors({ detectors: true });
  station.pollLocoNetDetectors("Sic");
  station.pollCanDetectors();
  await until(() => station.snapshot().loconetDetectors.some((d) => d.feedbackAddress === 5 && d.occupied && d.locoAddress === 1000));
  await until(() => !!station.snapshot().canDetectors[0]?.ports.find((p) => p.port === 2)?.locos.length);
  const port = station.snapshot().canDetectors[0]!.ports.find((p) => p.port === 2)!;
  expect(port.occupied).toBe(true);
  expect(port.occupancyKnown).toBe(true);
  expect(port.locos).toEqual([
    { address: 3, direction: "forward" }, { address: 1000, direction: "backward" }, { address: 12, direction: "forward" },
  ]);
});

it("merges the parts of several modules into the snapshot", () => {
  const s = new Station();
  s.addExtra(() => ({ demo: true }));
  s.addExtra(() => ({ routeRun: { routeId: "x", done: 0, total: 1, running: false } }));
  s.addExtra(() => ({ demo: false }));
  const snap = s.snapshot();
  expect(snap.routeRun).toEqual({ routeId: "x", done: 0, total: 1, running: false });
  expect(snap.demo).toBe(false); // last one wins
});

/* ---- Trägheit (Rampe) ---- */
const loco = (addr: number) => station.snapshot().locos.find((l) => l.address === addr);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lok mit Trägheit „rangier“ auf bekannte Stufe 0 bringen und eine Rampe auf 100 starten. */
async function startRamp(addr: number) {
  station.setPower(true);
  await until(() => station.snapshot().power === "on"); // vorher fährt drive() ohne Rampe
  station.setGarageEntry(addr, { inertia: "rangier" });
  station.driveDirect(addr, 0, true);
  await until(() => loco(addr)?.speed === 0);
  station.drive(addr, 100, true);
  expect(station.snapshot().ramps?.[addr]).toBe(100);
}

it("drive ohne Trägheit sendet sofort", async () => {
  station.setPower(true);
  await until(() => station.snapshot().power === "on");
  station.drive(2001, 90, true);
  await until(() => loco(2001)?.speed === 90);
  expect(station.snapshot().ramps).toBeUndefined();
});

it("drive mit Trägheit „rangier“ erreicht das Ziel nicht sofort, snapshot().ramps[addr] ist das Ziel", async () => {
  await startRamp(2002);
  await sleep(700);
  const s = loco(2002)!.speed;
  expect(s).toBeGreaterThan(0);
  expect(s).toBeLessThan(100);
  expect(station.snapshot().ramps).toEqual({ 2002: 100 });
  station.driveDirect(2002, 0, true);
});

it("stopLoco und emergencyStop räumen ramps", async () => {
  await startRamp(2003);
  station.stopLoco(2003, true);
  expect(station.snapshot().ramps).toBeUndefined();
  await startRamp(2003);
  station.emergencyStop();
  expect(station.snapshot().ramps).toBeUndefined();
  station.setPower(true);
});

it("driveDirect hebt eine laufende Rampe auf", async () => {
  await startRamp(2004);
  station.driveDirect(2004, 30, true);
  expect(station.snapshot().ramps).toBeUndefined();
  await until(() => loco(2004)?.speed === 30);
  await sleep(500);
  expect(loco(2004)!.speed).toBe(30);
  station.driveDirect(2004, 0, true);
});

it("Trägheit in der Garage ändern hebt die Rampe auf, die Lok bleibt auf ihrer Stufe", async () => {
  await startRamp(2005);
  await sleep(500);
  station.setGarageEntry(2005, { inertia: null });
  expect(station.snapshot().ramps).toBeUndefined();
  await sleep(100);
  const s = loco(2005)!.speed;
  await sleep(500);
  expect(loco(2005)!.speed).toBe(s);
  station.driveDirect(2005, 0, true);
});

it("Notaus oder Gleisspannung aus von der Zentrale (nicht über Station) räumen ramps", async () => {
  await startRamp(2007);
  station.client.send(cmd.emergencyStop()); // wie ein Handregler: an Station.emergencyStop vorbei
  await until(() => station.snapshot().power === "emergencyStop");
  expect(station.snapshot().ramps).toBeUndefined();
  const s = loco(2007)!.speed;
  await sleep(500);
  expect(loco(2007)!.speed).toBe(s);

  await startRamp(2007);
  station.client.send(cmd.trackPowerOff());
  await until(() => station.snapshot().power === "off");
  expect(station.snapshot().ramps).toBeUndefined();
  station.setPower(true);
  await until(() => station.snapshot().power === "on");
});

it("Lok-Nothalt von der Zentrale räumt die Rampe dieser Lok", async () => {
  await startRamp(2008);
  station.client.send(cmd.locoEStop(2008));
  await until(() => !!loco(2008)?.emergencyStop);
  expect(station.snapshot().ramps).toBeUndefined();
  await sleep(500);
  expect(loco(2008)!.speed).toBe(0);
  expect(loco(2008)!.emergencyStop).toBe(true);
});

it("Rampenänderung meldet den Zustand verzögert (setImmediate), nicht synchron", async () => {
  await startRamp(2009);
  await new Promise((r) => setImmediate(r));
  let events = 0;
  const count = () => { events++; };
  station.on("state", count);
  station.stopLoco(2009, true); // erreichbar aus einem state-Handler (Regel-Engine)
  expect(events).toBe(0);
  await new Promise((r) => setImmediate(r));
  expect(events).toBeGreaterThan(0);
  station.off("state", count);
});

it("Stopp oder Richtungswechsel an einem Handregler (an Station vorbei) heben die Rampe auf", async () => {
  await startRamp(2010);
  await until(() => (loco(2010)?.speed ?? 0) > 1);
  station.client.send(cmd.setLocoDrive(2010, 0, true)); // wie eine multiMaus
  await until(() => station.snapshot().ramps === undefined);
  await sleep(600);
  expect(loco(2010)!.speed).toBe(0);

  await startRamp(2010);
  await until(() => (loco(2010)?.speed ?? 0) > 1);
  const s = loco(2010)!.speed;
  station.client.send(cmd.setLocoDrive(2010, s, false));
  await until(() => station.snapshot().ramps === undefined);
  await sleep(600);
  expect(loco(2010)!.forward).toBe(false);
  expect(loco(2010)!.speed).toBe(s);
  station.driveDirect(2010, 0, true);
});

it("setPower(false) hebt die Rampen sofort auf", async () => {
  await startRamp(2011);
  station.setPower(false);
  expect(station.snapshot().ramps).toBeUndefined();
  station.setPower(true);
  await until(() => station.snapshot().power === "on");
});

it("locoEStop hebt die Rampe sofort auf, ohne auf die Rückmeldung zu warten", async () => {
  await startRamp(2012);
  station.locoEStop(2012);
  expect(station.snapshot().ramps).toBeUndefined();
  await until(() => !!loco(2012)?.emergencyStop);
  station.driveDirect(2012, 0, true);
});

it("drive startet keine Rampe, solange die Gleisspannung nicht an ist", async () => {
  station.setGarageEntry(2013, { inertia: "rangier" });
  station.driveDirect(2013, 0, true);
  await until(() => loco(2013)?.speed === 0);
  station.client.send(cmd.trackPowerOff());
  await until(() => station.snapshot().power === "off");
  expect(() => station.drive(2013, 100, true)).toThrow(/Gleisspannung ist aus/); // klare Meldung statt stillem Verwerfen
  expect(station.snapshot().ramps).toBeUndefined();
  station.setPower(true);
  await until(() => station.snapshot().power === "on");
  await sleep(300);
  expect(loco(2013)!.speed).toBe(0); // kein Sprung auf die Zielstufe beim Einschalten
});

it("Störung nur im Systemstatus (Rundruf verloren) räumt die Rampen", async () => {
  await startRamp(2014);
  // Systemstatus mit Bit „Gleisspannung aus“, ohne dass ein trackPower-Rundruf kommt
  (station as unknown as { apply(m: unknown): void }).apply({ type: "systemState", state: { centralState: 0x02, centralStateEx: 0, mainCurrent: 0, progCurrent: 0, filteredMainCurrent: 0, temperature: 0, supplyVoltage: 0, vccVoltage: 0, capabilities: 0 } });
  expect(station.snapshot().ramps).toBeUndefined();
  expect(station.snapshot().power).toBe("off");
  expect(() => station.drive(2014, 100, true)).toThrow(/Gleisspannung/); // bekannte Störung: keine neue Rampe
  expect(station.snapshot().ramps).toBeUndefined();
  // Erholung nur über den Systemstatus
  (station as unknown as { apply(m: unknown): void }).apply({ type: "systemState", state: { centralState: 0, centralStateEx: 0, mainCurrent: 0, progCurrent: 0, filteredMainCurrent: 0, temperature: 0, supplyVoltage: 0, vccVoltage: 0, capabilities: 0 } });
  expect(station.snapshot().power).toBe("on");
  station.driveDirect(2014, 0, true);
});

it("Gleisspannung aus: alle Loks (auch ohne Trägheit) fahren auf 0 zurück, Fahrstufen über 0 werden abgelehnt, nach dem Einschalten fährt nichts los", async () => {
  station.setPower(true);
  await until(() => station.snapshot().power === "on");
  station.drive(2017, 70, true); // ohne Trägheit
  station.drive(2018, 50, false);
  await until(() => loco(2017)?.speed === 70 && loco(2018)?.speed === 50);
  station.client.send(cmd.trackPowerOff()); // von außen, an Station vorbei
  await until(() => station.snapshot().power === "off");
  await until(() => loco(2017)?.speed === 0 && loco(2018)?.speed === 0);
  expect(loco(2018)!.forward).toBe(false); // Richtung bleibt
  expect(() => station.drive(2017, 30, true)).toThrow(/Gleisspannung ist aus/);
  expect(() => station.drive(2019, 30, true)).toThrow(/Gleisspannung ist aus/);
  station.drive(2017, 0, true); // Stopp bleibt erlaubt
  station.setPower(true);
  await until(() => station.snapshot().power === "on");
  await sleep(300);
  expect(loco(2017)!.speed).toBe(0);
  expect(loco(2018)!.speed).toBe(0);
});

it("setPower(false) setzt zuerst alle fahrenden Loks auf 0", async () => {
  station.setPower(true);
  await until(() => station.snapshot().power === "on");
  station.drive(2020, 40, true);
  await until(() => loco(2020)?.speed === 40);
  station.setPower(false);
  await until(() => loco(2020)?.speed === 0);
  station.setPower(true);
  await until(() => station.snapshot().power === "on");
});

it("ownLocos nennt Loks, die der Server selbst befehligt hat; nach Verbindungsende leer", async () => {
  expect(station.snapshot().ownLocos ?? []).not.toContain(2015);
  station.setPower(true);
  station.drive(2015, 10, true);
  station.setFunction(2016, 0, "on");
  expect(station.snapshot().ownLocos).toEqual(expect.arrayContaining([2015, 2016]));
  station.driveDirect(2015, 0, true);
});

it("drive fährt ohne Rampe, solange der Server die Lok selbst fährt (Fahrautomat, Einmessen)", async () => {
  station.setPower(true);
  station.setGarageEntry(2012, { inertia: "rangier" });
  station.driveDirect(2012, 0, true);
  await until(() => loco(2012)?.speed === 0);
  station.drivesItself = (a) => a === 2012;
  try {
    station.drive(2012, 100, true);
    expect(station.snapshot().ramps).toBeUndefined();
    await until(() => loco(2012)?.speed === 100);
  } finally {
    station.drivesItself = () => false;
  }
  station.driveDirect(2012, 0, true);
});

it("Verbindung schließen räumt ramps", async () => {
  await startRamp(2006);
  expect(station.snapshot().ownLocos).toBeDefined();
  station.client.disconnect();
  expect(station.snapshot().ramps).toBeUndefined();
  expect(station.snapshot().ownLocos).toBeUndefined();
});
