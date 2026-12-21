import { readFileSync, statfsSync } from "node:fs";
import os from "node:os";
import type { FastifyInstance } from "fastify";

/** Status des Rechners, auf dem OpenStellwerk läuft (Raspberry Pi, Mini-PC, Server …). Nur lesend; nur für Admins. */
export interface SystemInfo {
  at: number;
  host: { name: string; model?: string; os?: string; kernel: string; arch: string; node: string; uptimeSec: number; processUptimeSec: number };
  cpu: { model?: string; cores: number; mhz?: number; usagePercent?: number; perCore?: number[]; load: [number, number, number]; tempC?: number };
  memory: { totalBytes: number; availableBytes: number; swapTotalBytes: number; swapFreeBytes: number; processBytes: number };
  disks: { mount: string; device: string; type: string; totalBytes: number; freeBytes: number }[];
  network: { name: string; address: string; mac?: string }[];
  /** Raspberry Pi: Unterspannung oder Drosselung (Bits aus get_throttled), sonst undefined. */
  power?: { underVoltageNow: boolean; throttledNow: boolean; underVoltageSinceBoot: boolean; throttledSinceBoot: boolean };
}

export type CpuTimes = { idle: number; total: number };

/** Zeilen "cpuN user nice system idle iowait irq softirq steal …" aus /proc/stat. [0] ist die Summe, danach je Kern. */
export function parseCpuStat(text: string): CpuTimes[] {
  const out: CpuTimes[] = [];
  for (const line of text.split("\n")) {
    if (!/^cpu\d*\s/.test(line)) continue;
    const n = line.trim().split(/\s+/).slice(1, 9).map(Number); // user nice system idle iowait irq softirq steal
    if (n.length < 4 || n.some((x) => !Number.isFinite(x))) continue;
    out.push({ idle: n[3]! + (n[4] ?? 0), total: n.reduce((a, b) => a + b, 0) });
  }
  return out;
}

/** Auslastung in Prozent zwischen zwei Messungen. */
export function usage(a: CpuTimes, b: CpuTimes): number | undefined {
  const total = b.total - a.total;
  if (total <= 0) return undefined;
  return Math.min(100, Math.max(0, Math.round((1 - (b.idle - a.idle) / total) * 1000) / 10));
}

/** MemAvailable, SwapTotal … aus /proc/meminfo in Byte (die Datei nennt kB). */
export function parseMeminfo(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of text.split("\n")) {
    const m = /^(\w+):\s+(\d+)\s*kB/.exec(line);
    if (m) out[m[1]!] = Number(m[2]) * 1024;
  }
  return out;
}

const REAL_FS = new Set(["ext2", "ext3", "ext4", "vfat", "exfat", "ntfs", "ntfs3", "btrfs", "xfs", "f2fs", "zfs", "overlay"]);

/** Echte Datenträger aus /proc/mounts; je Gerät nur der kürzeste Einhängepunkt, ohne Container-Interna. */
export function parseMounts(text: string): { device: string; mount: string; type: string }[] {
  const byDevice = new Map<string, { device: string; mount: string; type: string }>();
  for (const line of text.split("\n")) {
    const [device, rawMount, type] = line.split(" ");
    if (!device || !rawMount || !type || !REAL_FS.has(type)) continue;
    const mount = rawMount.replace(/\\040/g, " ");
    if (/^\/(proc|sys|dev|run|snap|var\/lib\/(docker|containers))(\/|$)/.test(mount)) continue;
    const key = device === "overlay" ? mount : device;
    const known = byDevice.get(key);
    if (!known || mount.length < known.mount.length) byDevice.set(key, { device, mount, type });
  }
  return [...byDevice.values()];
}

/** "PRETTY_NAME" aus /etc/os-release. */
export function parseOsRelease(text: string): string | undefined {
  return /^PRETTY_NAME=("?)(.*)\1$/m.exec(text)?.[2];
}

/** Bits von `vcgencmd get_throttled` (Raspberry Pi). */
export function parseThrottled(value: number): NonNullable<SystemInfo["power"]> {
  return { underVoltageNow: !!(value & 0x1), throttledNow: !!(value & 0x4), underVoltageSinceBoot: !!(value & 0x10000), throttledSinceBoot: !!(value & 0x40000) };
}

export interface SystemDeps {
  read: (file: string) => string | undefined;
  statfs: (path: string) => { totalBytes: number; freeBytes: number } | undefined;
  os: Pick<typeof os, "hostname" | "release" | "arch" | "uptime" | "loadavg" | "cpus" | "totalmem" | "freemem" | "networkInterfaces">;
  processRss: () => number;
  processUptime: () => number;
  nodeVersion: string;
  now: () => number;
}

const realDeps: SystemDeps = {
  read: (file) => { try { return readFileSync(file, "utf8"); } catch { return undefined; } },
  statfs: (p) => {
    try { const s = statfsSync(p); return { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize }; } catch { return undefined; }
  },
  os,
  processRss: () => process.memoryUsage().rss,
  processUptime: () => process.uptime(),
  nodeVersion: process.version,
  now: () => Date.now(),
};

export class SystemInfoService {
  private last?: CpuTimes[];
  private lastAt = 0;
  private lastUsage: { usagePercent?: number; perCore?: number[] } = {};
  constructor(private readonly deps: SystemDeps = realDeps, private readonly dataDir?: string) {}

  info(): SystemInfo {
    const d = this.deps;
    const cpus = d.os.cpus();
    const stat = d.read("/proc/stat");
    const times = stat ? parseCpuStat(stat) : [];
    // One measurement for all viewers: over a few milliseconds (two tablets asking at once) the counters say nothing, so within a
    // second everybody gets the same result; after a long pause the average would be meaningless, so measuring starts again.
    const age = d.now() - this.lastAt;
    if (times.length > 0 && (!this.last || age >= 1000)) {
      const fits = this.last && this.last.length === times.length && age <= 10_000;
      this.lastUsage = fits ? { usagePercent: usage(this.last![0]!, times[0]!), perCore: times.slice(1).map((t, i) => usage(this.last![i + 1]!, t) ?? 0) } : {};
      this.last = times;
      this.lastAt = d.now();
    }
    const { usagePercent, perCore } = this.lastUsage;

    const mem = parseMeminfo(d.read("/proc/meminfo") ?? "");
    const tempRaw = Number(d.read("/sys/class/thermal/thermal_zone0/temp"));
    const modelRaw = d.read("/proc/device-tree/model") ?? d.read("/sys/devices/virtual/dmi/id/product_name");
    const throttled = d.read("/sys/devices/platform/soc/soc:firmware/get_throttled");

    const mounts = parseMounts(d.read("/proc/mounts") ?? "");
    const wanted = mounts.length > 0 ? mounts : [{ device: "", mount: "/", type: "" }];
    const disks = wanted.flatMap(({ mount, device, type }) => {
      const s = d.statfs(mount);
      return s && s.totalBytes > 0 ? [{ mount, device, type, ...s }] : [];
    });
    // The data folder may lie on a mount of its own that the list above does not show (bind mount, overlay).
    if (this.dataDir) {
      const s = d.statfs(this.dataDir);
      const inside = (mount: string) => this.dataDir === mount || this.dataDir!.startsWith(mount.endsWith("/") ? mount : `${mount}/`);
      const holder = disks.filter((x) => inside(x.mount)).sort((a, b) => b.mount.length - a.mount.length)[0];
      // every path lies under "/"; a different size gives away that it is another drive
      if (s && holder?.totalBytes !== s.totalBytes) disks.push({ mount: this.dataDir, device: "", type: "", ...s });
    }

    const network = Object.entries(d.os.networkInterfaces()).flatMap(([name, list]) =>
      (list ?? []).filter((a) => a.family === "IPv4" && !a.internal).map((a) => ({ name, address: a.address, mac: a.mac !== "00:00:00:00:00:00" ? a.mac : undefined })));

    const freq = Number(/^cpu MHz\s*:\s*([\d.]+)/m.exec(d.read("/proc/cpuinfo") ?? "")?.[1]);
    const rawModel = /^(?:model name|Model)\s*:\s*(.+)$/m.exec(d.read("/proc/cpuinfo") ?? "")?.[1] ?? cpus[0]?.model;
    const cpuModel = rawModel && rawModel.trim().toLowerCase() !== "unknown" ? rawModel : undefined; // ARM-Kerne melden oft nur "unknown"
    const [l1, l5, l15] = d.os.loadavg();
    return {
      at: d.now(),
      host: {
        name: d.os.hostname(),
        model: modelRaw?.replace(/\0/g, "").trim() || undefined,
        os: parseOsRelease(d.read("/etc/os-release") ?? ""),
        kernel: d.os.release(), arch: d.os.arch(), node: d.nodeVersion,
        uptimeSec: Math.round(d.os.uptime()), processUptimeSec: Math.round(d.processUptime()),
      },
      cpu: {
        model: cpuModel?.trim(), cores: cpus.length,
        mhz: Number.isFinite(freq) && freq > 0 ? Math.round(freq) : (cpus[0]?.speed || undefined),
        usagePercent, perCore, load: [l1 ?? 0, l5 ?? 0, l15 ?? 0],
        tempC: Number.isFinite(tempRaw) && tempRaw > 0 ? Math.round(tempRaw / 100) / 10 : undefined,
      },
      memory: {
        totalBytes: mem.MemTotal ?? d.os.totalmem(),
        availableBytes: mem.MemAvailable ?? d.os.freemem(),
        swapTotalBytes: mem.SwapTotal ?? 0, swapFreeBytes: mem.SwapFree ?? 0,
        processBytes: d.processRss(),
      },
      disks, network,
      power: throttled && /^(0x)?[0-9a-f]+$/i.test(throttled.trim()) ? parseThrottled(parseInt(throttled.trim(), 16)) : undefined, // the kernel prints hex, with or without 0x
    };
  }
}

export function registerSystemRoutes(app: FastifyInstance, service: SystemInfoService) {
  app.get("/api/system", async () => service.info());
}
