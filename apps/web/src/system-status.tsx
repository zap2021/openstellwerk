import { useEffect, useState } from "react";
import { api } from "./api";

/** Spiegel von apps/server/src/system-info.ts. */
export interface SystemInfo {
  at: number;
  host: { name: string; model?: string; os?: string; kernel: string; arch: string; node: string; uptimeSec: number; processUptimeSec: number };
  cpu: { model?: string; cores: number; mhz?: number; usagePercent?: number; perCore?: number[]; load: [number, number, number]; tempC?: number };
  memory: { totalBytes: number; availableBytes: number; swapTotalBytes: number; swapFreeBytes: number; processBytes: number };
  disks: { mount: string; device: string; type: string; totalBytes: number; freeBytes: number }[];
  network: { name: string; address: string; mac?: string }[];
  power?: { underVoltageNow: boolean; throttledNow: boolean; underVoltageSinceBoot: boolean; throttledSinceBoot: boolean };
}

const nf = (digits: number) => new Intl.NumberFormat("de-DE", { maximumFractionDigits: digits });
/** Byte als GB/MB (Datenträger werden wie von den Herstellern mit 1000 gerechnet, Arbeitsspeicher mit 1024). */
export function bytes(n: number, base: 1000 | 1024 = 1024): string {
  const units = base === 1000 ? ["Byte", "kB", "MB", "GB", "TB"] : ["Byte", "KiB", "MiB", "GiB", "TiB"];
  let v = n, i = 0;
  while (v >= base && i < units.length - 1) { v /= base; i++; }
  return `${nf(i >= 3 ? 1 : 0).format(v)} ${units[i]}`;
}
export function duration(sec: number): string {
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  if (sec < 60) return "unter 1 Min.";
  return d > 0 ? `${d} Tg. ${h} Std.` : h > 0 ? `${h} Std. ${m} Min.` : `${m} Min.`;
}
/** ok bis 70 %, warn bis 90 %, darüber kritisch. */
export const level = (percent: number) => (percent >= 90 ? "crit" : percent >= 70 ? "warn" : "ok");

function Meter({ percent, label }: { percent: number; label: string }) {
  const p = Math.min(100, Math.max(0, percent));
  return <div className={`meter ${level(p)}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p)}><i style={{ width: `${p}%` }} /></div>;
}

/** Verwaltung → Systemstatus: Auslastung, Speicher, Datenträger und Netz des Rechners, auf dem OpenStellwerk läuft. */
export function SystemStatusPage() {
  const [info, setInfo] = useState<SystemInfo>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let alive = true;
    const load = () => api<SystemInfo>("GET", "/api/system").then((v) => { if (alive) { setInfo(v); setError(undefined); } }, (e) => { if (alive) setError((e as Error).message); });
    void load();
    const h = setInterval(() => { if (!document.hidden) void load(); }, 3000);
    return () => { alive = false; clearInterval(h); };
  }, []);
  if (!info) return <p className={error ? "hint warn" : "hint"}>{error ?? "Lade …"}</p>;
  const { host, cpu, memory, disks, network, power } = info;
  const used = memory.totalBytes - memory.availableBytes;
  const usedPct = memory.totalBytes ? used / memory.totalBytes * 100 : 0;
  const swapUsed = memory.swapTotalBytes - memory.swapFreeBytes;
  const hot = cpu.tempC !== undefined ? (cpu.tempC >= 80 ? "crit" : cpu.tempC >= 70 ? "warn" : "ok") : undefined;
  return (
    <div className="sysstatus">
      {error && <p className="hint warn">Keine aktuellen Werte: {error}</p>}
      {(power?.underVoltageNow || power?.throttledNow) && <p className="hint warn">Der Rechner meldet gerade {power.underVoltageNow ? "Unterspannung" : "Drosselung durch Überhitzung"}. Prüfe das Netzteil und die Kühlung.</p>}
      {!(power?.underVoltageNow || power?.throttledNow) && (power?.underVoltageSinceBoot || power?.throttledSinceBoot) && <p className="hint">Seit dem Start gab es kurz {power.underVoltageSinceBoot ? "Unterspannung" : "Drosselung"}. Ein stärkeres Netzteil verhindert das.</p>}

      <section className="set-card">
        <h3>Rechner</h3>
        <dl className="kv">
          <dt>Modell</dt><dd>{host.model ?? "—"}</dd>
          <dt>Name</dt><dd>{host.name}</dd>
          <dt>System</dt><dd>{host.os ?? "—"} · Kernel {host.kernel} · {host.arch}</dd>
          <dt>Läuft seit</dt><dd>{duration(host.uptimeSec)} (OpenStellwerk: {duration(host.processUptimeSec)})</dd>
          <dt>Laufzeit</dt><dd>Node.js {host.node.replace(/^v/, "")}</dd>
        </dl>
      </section>

      <section className="set-card">
        <h3>Prozessor</h3>
        <p className="big">{cpu.usagePercent !== undefined ? `${nf(0).format(cpu.usagePercent)} %` : "…"} <span className="hint">Auslastung</span></p>
        {cpu.usagePercent !== undefined && <Meter percent={cpu.usagePercent} label="Prozessorauslastung" />}
        {cpu.perCore && cpu.perCore.length > 1 && (
          <div className="cores" aria-label="Auslastung je Kern">
            {cpu.perCore.map((p, i) => <div key={i} className="core"><Meter percent={p} label={`Kern ${i + 1}`} /><span>{i + 1}</span></div>)}
          </div>
        )}
        <dl className="kv">
          <dt>Prozessor</dt><dd>{cpu.model ? `${cpu.model} · ` : ""}{cpu.cores} {cpu.cores === 1 ? "Kern" : "Kerne"}{cpu.mhz ? ` · ${cpu.mhz} MHz` : ""}</dd>
          <dt>Last</dt><dd>{cpu.load.map((l) => nf(2).format(l)).join(" · ")} <span className="hint">(1 / 5 / 15 Min., bei {cpu.cores} {cpu.cores === 1 ? "Kern" : "Kernen"} ist {cpu.cores} voll)</span></dd>
          {cpu.tempC !== undefined && <><dt>Temperatur</dt><dd className={hot}>{nf(1).format(cpu.tempC)} °C</dd></>}
        </dl>
      </section>

      <section className="set-card">
        <h3>Arbeitsspeicher</h3>
        <p className="big">{nf(0).format(usedPct)} % <span className="hint">belegt: {bytes(used)} von {bytes(memory.totalBytes)}</span></p>
        <Meter percent={usedPct} label="Arbeitsspeicher" />
        <dl className="kv">
          <dt>Frei</dt><dd>{bytes(memory.availableBytes)}</dd>
          <dt>OpenStellwerk</dt><dd>{bytes(memory.processBytes)}</dd>
          {memory.swapTotalBytes > 0 && <><dt>Auslagerung</dt><dd>{bytes(swapUsed)} von {bytes(memory.swapTotalBytes)}</dd></>}
        </dl>
      </section>

      <section className="set-card">
        <h3>Datenträger</h3>
        {disks.length === 0 && <p className="hint">Keine Datenträger gefunden.</p>}
        {disks.map((d) => {
          const usedBytes = d.totalBytes - d.freeBytes;
          const pct = usedBytes / d.totalBytes * 100;
          return (
            <div key={d.mount} className="disk">
              <div className="diskhead"><strong>{d.mount}</strong><span className="hint">{[d.device, d.type].filter(Boolean).join(" · ")}</span></div>
              <Meter percent={pct} label={`Datenträger ${d.mount}`} />
              <p className="hint">{nf(0).format(pct)} % belegt · {bytes(d.freeBytes, 1000)} frei von {bytes(d.totalBytes, 1000)}</p>
            </div>
          );
        })}
      </section>

      <section className="set-card">
        <h3>Netzwerk</h3>
        {network.length === 0 ? <p className="hint">Keine Netzwerkverbindung mit IPv4-Adresse.</p> : (
          <dl className="kv">{network.map((n) => <div key={n.name + n.address}><dt>{n.name}</dt><dd>{n.address}{n.mac ? <span className="hint"> · {n.mac}</span> : null}</dd></div>)}</dl>
        )}
      </section>
    </div>
  );
}
