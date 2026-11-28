import dgram from "node:dgram";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildReadRequest, decryptWords, encryptWords, MAINTENANCE_PORT, MAINTENANCE_REFUSED, MaintenanceLength, MaintenanceRead, parseMaintenanceResponse, parseNetworkSettings } from "@openstellwerk/protocol";
import Fastify from "fastify";
import { readNetworkSettings, registerMaintenanceRoutes } from "./maintenance.js";

it("builds the read request in clear text, as measured on a z21 start", () => {
  expect(buildReadRequest(0x182, 12, 0x1234).toString("hex")).toBe("100082010000341200000000" + "0c000000");
  expect(buildReadRequest(0x181, MaintenanceLength.mac, 1).toString("hex")).toBe("10008101000001000000000006000000");
  expect(decryptWords(encryptWords(Uint8Array.from({ length: 16 }, (_, i) => i), 0x4711), 0x4711)).toEqual(Uint8Array.from({ length: 16 }, (_, i) => i));
});

it("parses the IP block the way the station sent it (network order, measured)", () => {
  const n = parseNetworkSettings(Buffer.from("c0a8b2c6ffffff00c0a8b201", "hex"));
  expect(n.asIs).toEqual({ ip: "192.168.178.198", mask: "255.255.255.0", gateway: "192.168.178.1" });
  expect(n.reversed.ip).toBe("198.178.168.192");
});

/** Frame as the real station answers it (measured): len cmd result seq param datalen data, clear text. */
const answer = (cmd: number, seq: number, result: number, data: Buffer) => {
  const f = Buffer.alloc(16 + data.length);
  f.writeUInt16LE(16 + data.length, 0); f.writeUInt16LE(cmd, 2); f.writeUInt16LE(result, 4); f.writeUInt16LE(seq, 6); f.writeUInt32LE(0x47, 8); f.writeUInt32LE(data.length, 12);
  data.copy(f, 16);
  return f;
};

/** A fake station that behaves like the measured one: answers only requests from source port 34472 with the exact length. */
const fake = dgram.createSocket("udp4");
beforeAll(() => new Promise<void>((r) => {
  fake.on("message", (buf, rinfo) => {
    if (rinfo.port !== MAINTENANCE_PORT) return;
    const cmd = buf.readUInt16LE(2), seq = buf.readUInt16LE(6), want = buf.readUInt32LE(12);
    const block = cmd === MaintenanceRead.ip ? Buffer.from("7f000001ffffff007f000001", "hex") : Buffer.from([1, 2, 3, 4, 5, 6]);
    fake.send(want === block.length ? answer(cmd, seq, 0, block) : answer(cmd, seq, MAINTENANCE_REFUSED, Buffer.alloc(want)), rinfo.port, rinfo.address);
  });
  fake.bind(21777, "127.0.0.1", r);
}));
afterAll(() => fake.close());

it("reads settings and MAC over the maintenance channel and detects the byte order", async () => {
  const info = await readNetworkSettings("127.0.0.1", { port: 21777, timeoutMs: 1000 });
  expect(info.mac).toBe("01:02:03:04:05:06");
  expect(info.verifiedOrder).toBe("asIs");
  expect(info.asIs.ip).toBe("127.0.0.1");
});

it("serves two parallel queries one after the other (they share the source port)", async () => {
  const [a, b] = await Promise.all([readNetworkSettings("127.0.0.1", { port: 21777, timeoutMs: 1000 }), readNetworkSettings("127.0.0.1", { port: 21777, timeoutMs: 1000 })]);
  expect(a.mac).toBe(b.mac);
});

it("says so when the local source port is taken", async () => {
  const blocker = dgram.createSocket("udp4");
  await new Promise<void>((r) => blocker.bind(MAINTENANCE_PORT, r));
  try {
    await expect(readNetworkSettings("127.0.0.1", { port: 21777, timeoutMs: 300 })).rejects.toMatchObject({ statusCode: 503 });
  } finally { blocker.close(); }
});

it("reports the refusal 0x1010 with a hint on the length", async () => {
  const refuse = dgram.createSocket("udp4");
  await new Promise<void>((r) => { refuse.on("message", (buf, rinfo) => refuse.send(answer(buf.readUInt16LE(2), buf.readUInt16LE(6), MAINTENANCE_REFUSED, Buffer.alloc(0)), rinfo.port, rinfo.address)); refuse.bind(21780, "127.0.0.1", r); });
  try {
    const err = await readNetworkSettings("127.0.0.1", { port: 21780, timeoutMs: 500 }).catch((e) => e as Error);
    expect(err).toMatchObject({ statusCode: 422 });
    expect((err as Error).message).toMatch(/0x1010/);
  } finally { refuse.close(); }
});

it("reports a clear timeout when nothing answers", async () => {
  await expect(readNetworkSettings("127.0.0.1", { port: 21778, timeoutMs: 300 })).rejects.toMatchObject({ statusCode: 504 });
});

it("does not mistake its own request for the answer when the target is the local machine (issue #2)", async () => {
  // Default port 34472 on 127.0.0.1: the request is sent from local port 34472 to itself. The echo has the same
  // address and sequence number as a real answer, but it is not one.
  await expect(readNetworkSettings("127.0.0.1", { timeoutMs: 300 })).rejects.toMatchObject({ statusCode: 504 });
});

it("names what it ignored when nothing valid arrives, so a timeout can be diagnosed (issue #2)", async () => {
  const stray = dgram.createSocket("udp4");
  await new Promise<void>((r) => {
    stray.on("message", (buf, rinfo) => {
      const wrong = Buffer.from(buf);
      wrong.writeUInt16LE((wrong.readUInt16LE(6) + 1) & 0xffff, 6); // an answer to some other request
      stray.send(wrong, rinfo.port, rinfo.address);
    });
    stray.bind(21779, "127.0.0.1", r);
  });
  try {
    const err = await readNetworkSettings("127.0.0.1", { port: 21779, timeoutMs: 300 }).catch((e) => e as Error);
    expect(err).toMatchObject({ statusCode: 504 });
    expect((err as Error).message).toMatch(/Keine Antwort/);
    expect((err as Error).message).toMatch(/1 andere\(s\) Datagramm\(e\) ignoriert/);
    expect((err as Error).message).toMatch(/127\.0\.0\.1:\d+/); // where it came from
  } finally { stray.close(); }
});

it("refuses the network query in demo mode with a clear message, and without a connection (issue #2)", async () => {
  const app = Fastify();
  const station = { demo: true, client: { host: "127.0.0.1" } };
  registerMaintenanceRoutes(app, station as never);
  const demo = await app.inject({ method: "GET", url: "/api/network" });
  expect(demo.statusCode).toBe(409);
  expect(demo.json().message).toMatch(/Demo-Modus/);
  station.demo = false;
  station.client.host = undefined as never;
  expect((await app.inject({ method: "GET", url: "/api/network" })).statusCode).toBe(409);
  await app.close();
});
