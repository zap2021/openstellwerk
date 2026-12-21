import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MonitorLeases } from "./monitor-leases.js";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function setup() {
  const now: Record<string, boolean> = {};
  const m = new MonitorLeases<"railcom" | "loconet">((p) => { Object.assign(now, p); }, 60_000);
  return { m, now };
}

it("schaltet erst ab, wenn die letzte Seite geht; „dauerhaft“ bleibt", () => {
  const { m, now } = setup();
  m.set("railcom", true, "a"); m.set("railcom", true, "b");
  m.set("railcom", false, "a");
  expect(now.railcom).toBe(true);
  m.set("railcom", false, "b");
  expect(now.railcom).toBe(false);
  m.set("railcom", true); m.set("railcom", true, "a"); m.set("railcom", false, "a");
  expect(now.railcom).toBe(true);
  expect(m.current()).toEqual({ railcom: true });
  m.set("railcom", false);
  expect(now.railcom).toBe(false);
});

it("räumt nach einer verschwundenen Seite auf, aber nicht nach einem kurzen Aussetzer", () => {
  const { m, now } = setup();
  m.set("loconet", true, "a"); m.set("loconet", true, "b");
  m.gone("a"); vi.advanceTimersByTime(30_000); m.back("a"); vi.advanceTimersByTime(60_000);
  m.gone("b"); vi.advanceTimersByTime(60_000);
  expect(now.loconet).toBe(true);
  m.gone("a"); vi.advanceTimersByTime(60_000);
  expect(now.loconet).toBe(false);
});
