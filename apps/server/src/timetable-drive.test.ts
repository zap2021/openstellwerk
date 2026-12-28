import { expect, it } from "vitest";
import type { Instance, Trip } from "@openstellwerk/timetable";
import type { SignalBox } from "./layout.js";
import type { Station } from "./station.js";
import { TimetableRunner } from "./timetable.js";
import type { TrainStore } from "./trains.js";

/** Welche Abfahrten der Server fährt; der übrige Ablauf steht in timetable.test.ts. */
function setup() {
  let on = true;
  const calls: string[] = [];
  const train = { id: "t1", name: "RE 1", address: 3 };
  const runner = new TimetableRunner({ addExtra: () => undefined, on: () => undefined } as unknown as Station, {} as SignalBox, { get: () => train } as unknown as TrainStore, undefined, {
    powered: () => on, onDeparture: (t) => calls.push(`fährt ${t.id}`), onNotDriven: (t) => calls.push(`fährt nicht ${t.id}`),
  });
  const inner = runner as unknown as { trips: Trip[]; instances: Instance[]; announce(): void };
  inner.trips = [{ id: "f1", trainId: "t1", routeId: "r1", drive: "forward" } as unknown as Trip];
  const step = (...list: [day: number, status: string][]) => { inner.instances = list.map(([day, status]) => ({ id: "f1#0", tripId: "f1", day, status }) as unknown as Instance); inner.announce(); };
  return { calls, step, power: (v: boolean) => { on = v; } };
}

it("fährt eine Abfahrt, die ohne Gleisspannung fällig war, auch nach dem Einschalten nicht", () => {
  const { calls, step, power } = setup();
  power(false);
  step([0, "waiting"]);
  power(true);
  step([0, "waiting"]);
  step([0, "set"]);
  expect(calls).toEqual(["fährt nicht f1"]);
});

it("fährt dieselbe Abfahrt an jedem Modelltag, je Tag einmal", () => {
  const { calls, step } = setup();
  step([0, "set"]); step([0, "set"]);
  step([0, "done"], [1, "waiting"]);
  step([0, "done"], [1, "set"]);
  expect(calls).toEqual(["fährt f1", "fährt f1"]);
});
