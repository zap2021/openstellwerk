import dgram from "node:dgram";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildHandshakeRequest, buildReadRequest, buildWriteIpRequest, checkIpSettings, decryptWords, encryptWords, MAINTENANCE_PORT, MAINTENANCE_REFUSED, MaintenanceLength, MaintenanceRead, parseMaintenanceResponse, parseNetworkSettings } from "@openstellwerk/protocol";
import Fastify from "fastify";
import { readNetworkSettings, registerMaintenanceRoutes, writeNetworkSettings } from "./maintenance.js";

it("builds the read request in clear text, as measured on a z21 start", () => {
  expect(buildReadRequest(0x182, 12, 0x1234).toString("hex")).toBe("100082010000341200000000" + "0c000000");
  expect(buildReadRequest(0x181, MaintenanceLength.mac, 1).toString("hex")).toBe("10008101000001000000000006000000");
  expect(decryptWords(encryptWords(Uint8Array.from({ length: 16 }, (_, i) => i), 0x4711), 0x4711)).toEqual(Uint8Array.from({ length: 16 }, (_, i) => i));
});

// Reference frames recorded from the original tool (2026-11-28, issue #28): its requests, which carry no device identifiers.
const RECORDED_201_REQUEST = "308001022300d6c5a8b3dcb6cdb6b400574c2349cdb6b400574c2349cdb6b400574c2349cdb6b400574c2349cdb6b400";
const RECORDED_192_REQUEST = "1c8092010000cfc779a115a4d4b4d502ec9473e2be862bbb869e8b5b";

it("decrypts a 0x201 answer: MAC, serial number and IP block come out readable and the cipher round-trips", () => {
  // Made-up answer (the real one carries the station's serial number and is not kept in the repository). Layout as measured on a z21 start:
  // MAC at +0, serial number as ASCII digits at +8, the IP block somewhere in the rest.
  const seq = 0x1234;
  const plain = Buffer.alloc(160);
  Buffer.from("021122334455", "hex").copy(plain, 0);
  plain.write("0000000001", 8, "latin1");
  Buffer.from("c0a8b2c6ffffff00c0a8b201", "hex").copy(plain, 40);
  const head = Buffer.alloc(8);
  head.writeUInt16LE(168 | 0x8000, 0); head.writeUInt16LE(0x201, 2); head.writeUInt16LE(0, 4); head.writeUInt16LE(seq, 6);
  const raw = Buffer.concat([head, Buffer.from(encryptWords(plain, seq))]);
  const back = Buffer.from(decryptWords(raw.subarray(8), raw.readUInt16LE(6)));
  expect(back.subarray(0, 6).toString("hex")).toBe("021122334455");
  expect(back.subarray(8, 18).toString("latin1")).toBe("0000000001");
  expect(back.includes(Buffer.from("c0a8b2c6ffffff00c0a8b201", "hex"))).toBe(true);
  expect(back).toEqual(plain);
  // the cipher chains to the PREVIOUS CIPHERTEXT word (checked against the original tool's request below), so equal plaintext words do not give equal ciphertext words
  expect(Buffer.from(encryptWords(Buffer.alloc(16), seq)).subarray(0, 4).equals(Buffer.from(encryptWords(Buffer.alloc(16), seq)).subarray(4, 8))).toBe(false);
});

it("builds the handshake 0x201 and the write 0x192 byte for byte like the original tool", () => {
  // handshake: everything except the uninitialised result word (+4) is recorded; mode 3 = before writing
  const hs = buildHandshakeRequest(3, 0xc5d6);
  const rec = Buffer.from(RECORDED_201_REQUEST, "hex");
  expect(hs.length).toBe(48);
  expect(hs.subarray(0, 4)).toEqual(rec.subarray(0, 4));
  expect(hs.subarray(6)).toEqual(rec.subarray(6));
  expect(Buffer.from(decryptWords(hs.subarray(8), 0xc5d6)).toString("hex")).toBe("0300000000000000" + "ff".repeat(32));
  expect(buildHandshakeRequest(1, 1)[2]).toBe(0x01);
  // write: complete frame recorded (seq 0xc7cf, unchanged values 192.168.178.198 / 255.255.255.0 / 192.168.178.1)
  expect(buildWriteIpRequest({ ip: "192.168.178.198", mask: "255.255.255.0", gateway: "192.168.178.1" }, 0xc7cf).toString("hex")).toBe(RECORDED_192_REQUEST);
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

// ---- IP-Adresse ändern (Issue #28): nichts wird gesendet, solange es nicht freigeschaltet und plausibel ist ----

it("the write frame is sealed: bit 15 of the length, readable only after decryption (network order inside)", () => {
  const f = buildWriteIpRequest({ ip: "192.168.178.198", mask: "255.255.255.0", gateway: "192.168.178.1" }, 0x1234);
  expect(f.readUInt16LE(0)).toBe(0x801c);
  expect(f.readUInt16LE(2)).toBe(0x192);
  expect(Buffer.from(decryptWords(f.subarray(8), 0x1234)).toString("hex")).toBe("000000000c000000" + "c0a8b2c6ffffff00c0a8b201");
});

it("accepts a plausible setting and names every problem of an implausible one", () => {
  expect(checkIpSettings({ ip: "192.168.178.50", mask: "255.255.255.0", gateway: "192.168.178.1" })).toEqual([]);
  expect(checkIpSettings({ ip: "192.168.0.111", mask: "255.255.0.0", gateway: "192.168.1.1" })).toEqual([]);
  expect(checkIpSettings({ ip: "192.168.178.50", mask: "255.255.255.0", gateway: "192.168.179.1" }).join()).toMatch(/nicht im selben Netz/);
  expect(checkIpSettings({ ip: "192.168.178.0", mask: "255.255.255.0", gateway: "192.168.178.1" }).join()).toMatch(/Netzadresse/);
  expect(checkIpSettings({ ip: "192.168.178.255", mask: "255.255.255.0", gateway: "192.168.178.1" }).join()).toMatch(/Broadcast/);
  expect(checkIpSettings({ ip: "192.168.178.5", mask: "255.0.255.0", gateway: "192.168.178.1" }).join()).toMatch(/keine gültige Maske/);
  expect(checkIpSettings({ ip: "192.168.178.5", mask: "255.255.255.255", gateway: "192.168.178.1" }).join()).toMatch(/Maske/);
  expect(checkIpSettings({ ip: "127.0.0.1", mask: "255.255.255.0", gateway: "127.0.0.2" }).join()).toMatch(/eigenen Geräts/);
  expect(checkIpSettings({ ip: "224.0.0.1", mask: "255.255.255.0", gateway: "224.0.0.2" }).join()).toMatch(/Multicast/);
  expect(checkIpSettings({ ip: "192.168.178.300", mask: "255.255.255.0", gateway: "192.168.178.1" }).join()).toMatch(/vier Zahlen/);
  expect(checkIpSettings({ ip: "192.168.178.5", mask: "255.255.255.0", gateway: "192.168.178.5" }).join()).toMatch(/nicht gleich/);
});

describe("writeNetworkSettings", () => {
  const got: Buffer[] = [];
  let silentHandshake = false, refuseHandshake = false;
  const station = dgram.createSocket("udp4");
  beforeAll(() => new Promise<void>((r) => {
    station.on("message", (buf, rinfo) => {
      got.push(Buffer.from(buf));
      const cmd = buf.readUInt16LE(2), seq = buf.readUInt16LE(6);
      if (rinfo.port !== MAINTENANCE_PORT) return;
      if (cmd === 0x201 || cmd === 0x192) {
        // the real station: handshake and write are answered with result 0 (unless the test switches the handshake off)
        if (cmd === 0x201 && silentHandshake) return;
        if (cmd === 0x201 && refuseHandshake) return void station.send(answer(cmd, seq, 0x1010, Buffer.alloc(0)), rinfo.port, rinfo.address);
        return void station.send(answer(cmd, seq, 0, Buffer.alloc(0)), rinfo.port, rinfo.address);
      }
      const block = cmd === MaintenanceRead.ip ? Buffer.from("7f000001ffffff007f000001", "hex") : Buffer.from([1, 2, 3, 4, 5, 6]);
      station.send(answer(cmd, seq, 0, block), rinfo.port, rinfo.address);
    });
    station.bind(21790, "127.0.0.1", r);
  }));
  afterAll(() => station.close());
  const wanted = { ip: "192.168.178.50", mask: "255.255.255.0", gateway: "192.168.178.1" };
  const writes = () => got.filter((b) => b.readUInt16LE(2) === 0x192);
  const readBack = async (): Promise<never> => { throw new Error("nicht erreichbar"); };

  it("sends nothing while it is not switched on", async () => {
    got.length = 0;
    await expect(writeNetworkSettings("127.0.0.1", wanted, { port: 21790, enabled: false, timeoutMs: 300 })).rejects.toMatchObject({ statusCode: 403 });
    expect(got).toHaveLength(0);
  });

  it("sends nothing for implausible values", async () => {
    got.length = 0;
    await expect(writeNetworkSettings("127.0.0.1", { ...wanted, gateway: "10.0.0.1" }, { port: 21790, enabled: true, timeoutMs: 300 })).rejects.toMatchObject({ statusCode: 400 });
    expect(got).toHaveLength(0);
  });

  it("writes the new block once, after reading the current one, and reports the readback", async () => {
    got.length = 0;
    const r = await writeNetworkSettings("127.0.0.1", wanted, {
      port: 21790, enabled: true, timeoutMs: 500,
      readBack: async () => ({ raw: "", asIs: wanted, reversed: wanted, mac: "01:02:03:04:05:06", verifiedOrder: "asIs" }),
    });
    expect(r.acknowledged).toBe(true);
    expect(r.message).toMatch(/zurückgelesen/);
    expect(writes()).toHaveLength(1);
    const w = writes()[0]!;
    expect(w.readUInt16LE(0)).toBe(0x801c); // sealed like the original tool's frame
    expect(Buffer.from(decryptWords(w.subarray(8), w.readUInt16LE(6))).subarray(8).toString("hex")).toBe("c0a8b232ffffff00c0a8b201");
    // the readings come first, then the handshake (mode 3), then the write
    const order = got.map((b) => b.readUInt16LE(2));
    expect(order[0]).not.toBe(0x192);
    expect(order.slice(-2)).toEqual([0x201, 0x192]);
    const hs = got[got.length - 2]!;
    expect(Buffer.from(decryptWords(hs.subarray(8), hs.readUInt16LE(6))).readUInt32LE(0)).toBe(3);
  });

  it("writes nothing when the station does not answer the handshake, and says so", async () => {
    got.length = 0; silentHandshake = true;
    try {
      await expect(writeNetworkSettings("127.0.0.1", wanted, { port: 21790, enabled: true, timeoutMs: 300, readBack })).rejects.toMatchObject({ statusCode: 504, message: expect.stringMatching(/Handshake.*nichts geschrieben/) });
    } finally { silentHandshake = false; }
    expect(writes()).toHaveLength(0);
  });

  it("writes nothing when the station refuses the handshake", async () => {
    got.length = 0; refuseHandshake = true;
    try {
      await expect(writeNetworkSettings("127.0.0.1", wanted, { port: 21790, enabled: true, timeoutMs: 300, readBack })).rejects.toMatchObject({ statusCode: 422, message: expect.stringMatching(/Handshake.*abgelehnt/) });
    } finally { refuseHandshake = false; }
    expect(writes()).toHaveLength(0);
  });

  it("says plainly when the station cannot be read at the new address", async () => {
    const r = await writeNetworkSettings("127.0.0.1", wanted, { port: 21790, enabled: true, timeoutMs: 500, readBack });
    expect(r.acknowledged).toBe(true);
    expect(r.readBack).toBeUndefined();
    expect(r.message).toMatch(/nicht oder mit anderen Werten erreichbar/);
  });

  it("the route needs the new address repeated and is off by default", async () => {
    const app = Fastify();
    registerMaintenanceRoutes(app, { demo: false, client: { host: "127.0.0.1" } } as never);
    got.length = 0;
    const noConfirm = await app.inject({ method: "POST", url: "/api/network", payload: wanted });
    expect(noConfirm.statusCode).toBe(400);
    const off = await app.inject({ method: "POST", url: "/api/network", payload: { ...wanted, confirm: wanted.ip } });
    expect(off.statusCode).toBe(403);
    expect(got).toHaveLength(0);
    await app.close();
  });
});
