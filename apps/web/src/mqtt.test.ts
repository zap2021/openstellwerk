import { expect, it } from "vitest";
import { brokerAddresses, refusedText } from "./mqtt";

it("erklärt Verworfenes: fremdes Thema, zu groß, zu oft", () => {
  const topic = "openstellwerk/vision/kamera/report";
  expect(refusedText("kamera", { topic: "haus/licht", at: 0 })).toMatch(/„haus\/licht“.*„openstellwerk\/vision\/kamera\/“/);
  expect(refusedText("kamera", { topic, at: 0, tooBig: true })).toMatch(/64 kB/);
  expect(refusedText("kamera", { topic: "", at: 0, tooBig: true })).not.toContain("„“");
  expect(refusedText("kamera", { topic, at: 0, tooFast: true })).toMatch(/20 .*Sekunde/);
});

it("nennt die Adresse, die am Gerät einzutragen ist", () => {
  expect(brokerAddresses({ mode: "off", addresses: [] })).toEqual([]);
  expect(brokerAddresses({ mode: "local", addresses: [] })).toEqual(["127.0.0.1"]);
  expect(brokerAddresses({ mode: "lan", addresses: ["192.168.1.5", "10.0.0.2"] })).toEqual(["192.168.1.5", "10.0.0.2"]);
});
