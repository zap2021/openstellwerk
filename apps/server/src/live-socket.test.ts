import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LiveSocket, type RawSocket } from "./live-socket.js";

class Fake implements RawSocket {
  readyState = 1; bufferedAmount = 0; sent: string[] = []; pings = 0; terminated = false;
  private handlers: Record<string, () => void> = {};
  send(d: string) { this.sent.push(d); }
  ping() { this.pings++; }
  terminate() { this.terminated = true; this.readyState = 3; }
  on(e: string, f: () => void) { this.handlers[e] = f; }
  fire(e: string) { this.handlers[e]?.(); }
}
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("lässt Meldungen aus, wenn der Browser nicht liest, und reicht nur den neuesten Zustand nach", () => {
  const s = new Fake();
  let n = 1;
  const live = new LiveSocket(s, () => ({ n }), () => ({ beat: true }), { softLimit: 100, beatMs: 1000 });
  expect(s.sent).toEqual(['{"beat":true}', '{"n":1}']);
  s.bufferedAmount = 101;
  for (n = 2; n < 500; n++) { live.sendState(); live.send({ wire: n }); }
  expect(s.sent).toHaveLength(2);
  s.bufferedAmount = 0;
  vi.advanceTimersByTime(1000);
  expect(s.sent.slice(2)).toEqual(['{"beat":true}', '{"n":500}']);
});

it("trennt einen Browser, der kein Lebenszeichen mehr gibt, und behält einen, der antwortet", () => {
  const dead = new Fake(), ok = new Fake();
  for (const s of [dead, ok]) new LiveSocket(s, () => ({}), () => ({}), { beatMs: 1000, deadMs: 5000 });
  for (let i = 0; i < 10; i++) { vi.advanceTimersByTime(1000); ok.fire("pong"); }
  expect(dead.terminated).toBe(true);
  expect(ok.terminated).toBe(false);
  ok.fire("close");
  const pings = ok.pings;
  vi.advanceTimersByTime(5000);
  expect(ok.pings).toBe(pings);
});
