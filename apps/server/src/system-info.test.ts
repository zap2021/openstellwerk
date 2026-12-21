import { describe, expect, it } from "vitest";
import { SystemInfoService, parseCpuStat, parseMeminfo, parseMounts, parseOsRelease, parseThrottled, usage, type SystemDeps } from "./system-info.js";
import { requiredRole } from "./roles.js";

const STAT1 = "cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 50 0 50 400 0 0 0 0 0 0\ncpu1 50 0 50 400 0 0 0 0 0 0\nintr 1\n";
const STAT2 = "cpu  200 0 200 900 0 0 0 0 0 0\ncpu0 150 0 150 400 0 0 0 0 0 0\ncpu1 50 0 50 500 0 0 0 0 0 0\n";

describe("Parser", () => {
  it("liest /proc/stat und berechnet die Auslastung", () => {
    const a = parseCpuStat(STAT1), b = parseCpuStat(STAT2);
    expect(a).toHaveLength(3);
    expect(usage(a[0]!, b[0]!)).toBe(66.7); // 200 von 300 Ticks nicht im Leerlauf
    expect(usage(a[1]!, b[1]!)).toBe(100);
    expect(usage(a[2]!, b[2]!)).toBe(0);
    expect(usage(a[0]!, a[0]!)).toBeUndefined();
  });
  it("liest /proc/meminfo in Byte", () => {
    expect(parseMeminfo("MemTotal:        7340032 kB\nMemAvailable:    1048576 kB\nHugePages_Total:       0\n")).toEqual({ MemTotal: 7340032 * 1024, MemAvailable: 1048576 * 1024 });
  });
  it("findet echte Datenträger und blendet Systemeinhängungen aus", () => {
    const text = [
      "/dev/mmcblk0p2 / ext4 rw 0 0", "/dev/mmcblk0p1 /boot/firmware vfat rw 0 0", "/dev/mmcblk0p2 /var/lib/x ext4 rw 0 0",
      "proc /proc proc rw 0 0", "tmpfs /run tmpfs rw 0 0", "/dev/sda1 /mnt/usb\\040stick ext4 rw 0 0", "/dev/sdb1 /sys/fs/foo ext4 rw 0 0",
    ].join("\n");
    expect(parseMounts(text).map((m) => m.mount)).toEqual(["/", "/boot/firmware", "/mnt/usb stick"]);
  });
  it("liest den Namen des Betriebssystems", () => {
    expect(parseOsRelease('NAME="Debian"\nPRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\n')).toBe("Debian GNU/Linux 12 (bookworm)");
    expect(parseOsRelease("")).toBeUndefined();
  });
  it("deutet die Bits von get_throttled", () => {
    expect(parseThrottled(0)).toEqual({ underVoltageNow: false, throttledNow: false, underVoltageSinceBoot: false, throttledSinceBoot: false });
    expect(parseThrottled(0x50005)).toEqual({ underVoltageNow: true, throttledNow: true, underVoltageSinceBoot: true, throttledSinceBoot: true });
    expect(parseThrottled(0x10000).underVoltageSinceBoot).toBe(true);
  });
});

function fake(files: Record<string, string>, extra: Partial<SystemDeps> = {}): SystemDeps {
  let t = 1_000_000;
  return {
    read: (f) => files[f],
    statfs: (p) => ({ "/": { totalBytes: 32e9, freeBytes: 20e9 }, "/boot/firmware": { totalBytes: 5e8, freeBytes: 4e8 } }[p]),
    os: {
      hostname: () => "pi", release: () => "6.1.0", arch: () => "arm64", uptime: () => 3600.4, loadavg: () => [0.5, 0.4, 0.3],
      cpus: () => [{ model: "ARM", speed: 1800, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }, { model: "ARM", speed: 1800, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }],
      totalmem: () => 8e9, freemem: () => 1e9,
      networkInterfaces: () => ({ lo: [{ address: "127.0.0.1", family: "IPv4", internal: true, mac: "00:00:00:00:00:00" } as never], eth0: [{ address: "192.168.0.5", family: "IPv4", internal: false, mac: "dc:a6:32:00:00:01" } as never, { address: "fe80::1", family: "IPv6", internal: false, mac: "dc:a6:32:00:00:01" } as never] }),
    },
    processRss: () => 120e6, processUptime: () => 99.6, nodeVersion: "v22.0.0",
    now: () => (t += 2000),
    ...extra,
  };
}

describe("SystemInfoService", () => {
  const files: Record<string, string> = {
    "/proc/stat": STAT1, "/proc/meminfo": "MemTotal: 7000000 kB\nMemAvailable: 3000000 kB\nSwapTotal: 100000 kB\nSwapFree: 40000 kB\n",
    "/proc/mounts": "/dev/mmcblk0p2 / ext4 rw 0 0\n/dev/mmcblk0p1 /boot/firmware vfat rw 0 0\n",
    "/sys/class/thermal/thermal_zone0/temp": "54321\n", "/proc/device-tree/model": "Raspberry Pi 4 Model B\0",
    "/etc/os-release": 'PRETTY_NAME="Raspberry Pi OS"\n', "/sys/devices/platform/soc/soc:firmware/get_throttled": "0x50000\n",
  };
  it("fasst Rechner, Speicher, Datenträger, Netz und Temperatur zusammen", () => {
    const svc = new SystemInfoService(fake(files));
    const first = svc.info();
    expect(first.cpu.usagePercent).toBeUndefined(); // noch nichts zum Vergleichen
    files["/proc/stat"] = STAT2;
    const i = svc.info();
    expect(i.cpu).toMatchObject({ cores: 2, usagePercent: 66.7, perCore: [100, 0], load: [0.5, 0.4, 0.3], tempC: 54.3 });
    expect(i.host).toMatchObject({ name: "pi", model: "Raspberry Pi 4 Model B", os: "Raspberry Pi OS", uptimeSec: 3600, processUptimeSec: 100 });
    expect(i.memory).toEqual({ totalBytes: 7000000 * 1024, availableBytes: 3000000 * 1024, swapTotalBytes: 100000 * 1024, swapFreeBytes: 40000 * 1024, processBytes: 120e6 });
    expect(i.disks.map((x) => [x.mount, x.totalBytes])).toEqual([["/", 32e9], ["/boot/firmware", 5e8]]);
    expect(i.network).toEqual([{ name: "eth0", address: "192.168.0.5", mac: "dc:a6:32:00:00:01" }]);
    expect(i.power).toEqual({ underVoltageNow: false, throttledNow: false, underVoltageSinceBoot: true, throttledSinceBoot: true });
  });
  it("kommt auch ohne /proc zurecht (anderes Betriebssystem)", () => {
    const i = new SystemInfoService(fake({})).info();
    expect(i.cpu.usagePercent).toBeUndefined();
    expect(i.cpu.tempC).toBeUndefined();
    expect(i.memory.totalBytes).toBe(8e9);
    expect(i.memory.availableBytes).toBe(1e9);
    expect(i.power).toBeUndefined();
    expect(i.disks.map((d) => d.mount)).toEqual(["/"]);
  });
  it("verschweigt den nichtssagenden Prozessornamen \"unknown\"", () => {
    const deps = fake({ "/proc/cpuinfo": "model name\t: unknown\n" });
    deps.os.cpus = () => [{ model: "unknown", speed: 0, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }];
    expect(new SystemInfoService(deps).info().cpu.model).toBeUndefined();
  });
  it("gibt gleichzeitigen Zuschauern denselben Wert und misst nach langer Pause neu", () => {
    let t = 1_000_000;
    const f = { ...files, "/proc/stat": STAT1 };
    const svc = new SystemInfoService(fake(f, { now: () => t }));
    svc.info();
    t += 3000; f["/proc/stat"] = STAT2;
    expect(svc.info().cpu.usagePercent).toBe(66.7);
    t += 20;
    expect(svc.info().cpu).toMatchObject({ usagePercent: 66.7, perCore: [100, 0] });
    t += 60_000;
    expect(svc.info().cpu.usagePercent).toBeUndefined();
  });
  it("liest get_throttled mit und ohne 0x", () => {
    for (const v of ["50005\n", "0x50005\n"]) expect(new SystemInfoService(fake({ ...files, "/sys/devices/platform/soc/soc:firmware/get_throttled": v })).info().power?.underVoltageNow).toBe(true);
  });
  it("nimmt den Datenordner dazu, wenn er auf einem eigenen Laufwerk liegt", () => {
    const deps = fake({ "/proc/mounts": "/dev/sda1 /mnt/usb ext4 rw 0 0\n" }, { statfs: (p) => (p === "/mnt/usb" || p === "/daten" ? { totalBytes: 1e9, freeBytes: 5e8 } : undefined) });
    expect(new SystemInfoService(deps, "/daten").info().disks.map((d) => d.mount)).toEqual(["/mnt/usb", "/daten"]);
  });
});

describe("Zugriff", () => {
  it("/api/system bleibt der Verwaltung vorbehalten", () => {
    expect(requiredRole("GET", "/api/system")).toBe("admin");
  });
});
