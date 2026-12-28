import { expect, it } from "vitest";
import { brokerAddresses, holding, inOrder, isPast, refusedText } from "./mqtt";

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

it("verwirft Antworten und Fehler, die eine neuere Antwort überholt hat", () => {
  const order = inOrder();
  const first = order.ask(), second = order.ask();
  expect(second()).toBe(true);
  expect(first()).toBe(false);
  const third = order.ask();
  order.outdate(); // eine Änderung ist fertig: Was vorher gefragt wurde, kennt sie nicht
  expect(third()).toBe(false);
  expect(order.ask()()).toBe(true);
});

it("nennt Verworfenes erst „früher“, wenn das Gerät danach eine Weile richtig sendet", () => {
  const refused = { topic: "x", at: 10_000 };
  expect(isPast(refused, undefined)).toBe(false);
  expect(isPast(refused, { topic: "y", at: 9_000 })).toBe(false);
  expect(isPast(refused, { topic: "y", at: 10_050 })).toBe(false); // sendet abwechselnd Richtiges und Falsches
  expect(isPast(refused, { topic: "y", at: 15_001 })).toBe(true);
});

it("holding: Schutz schon während der Anfrage nach einem Passwort", () => {
  expect(holding(0, 0)).toBe(false);
  expect(holding(0, 1)).toBe(true);
  expect(holding(1, 0)).toBe(true);
});
