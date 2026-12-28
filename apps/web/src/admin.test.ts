import { expect, it } from "vitest";
import type { StationState } from "./api";
import { ADMIN_GROUPS, adminPages } from "./admin";

it("„Plan bearbeiten“ geht immer: ohne Zentrale, mit Booster und mit Z21", () => {
  const state = (connected: boolean, kind?: string) => ({ connected, hw: kind && { kind } }) as unknown as StationState;
  for (const s of [undefined, state(false), state(true, "booster"), state(true, "decoder"), state(true, "z21")]) expect(adminPages(s)).toContain("scenery");
  expect(ADMIN_GROUPS.find((g) => g.title === "Licht")?.pages).toContainEqual(["scenery", "Plan bearbeiten"]);
});

it("„MQTT-Zugänge“ steht unter „Verbindung“ und geht immer, auch ohne Zentrale", () => {
  const state = (connected: boolean, kind?: string) => ({ connected, hw: kind && { kind } }) as unknown as StationState;
  for (const s of [undefined, state(false), state(true, "booster"), state(true, "decoder"), state(true, "z21")]) expect(adminPages(s)).toContain("mqtt");
  expect(ADMIN_GROUPS.find((g) => g.title === "Verbindung")?.pages).toContainEqual(["mqtt", "MQTT-Zugänge"]);
});
