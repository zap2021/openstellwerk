import { useEffect, useMemo, useState } from "react";
import { modelNow, type ClockState } from "@openstellwerk/timetable";

/**
 * Model time at browser time `browserNow`, but on the server's clock: `serverNow` was the server time when the
 * snapshot arrived at browser time `receivedAt`. Without `serverNow` the browser clock is used as is.
 */
export function modelNowSkewed(clock: ClockState, browserNow: number, serverNow: number | undefined, receivedAt: number): number {
  return modelNow(clock, serverNow === undefined ? browserNow : browserNow + (serverNow - receivedAt));
}

/**
 * Model time in whole seconds; ticks every second while the clock runs, stays put when it is stopped.
 * `serverNow` (from the snapshot) corrects a browser clock that differs from the server's.
 */
export function useModelTime(clock: ClockState, serverNow?: number): number {
  const [now, setNow] = useState(() => Date.now());
  // offset server − browser, captured whenever a snapshot with a new server time arrives
  const receivedAt = useMemo(() => Date.now(), [serverNow]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setNow(Date.now());
    if (!clock.running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [clock.running, clock.factor, clock.baseModel, clock.baseReal]);
  return Math.floor(modelNowSkewed(clock, Math.max(now, receivedAt), serverNow, receivedAt));
}
