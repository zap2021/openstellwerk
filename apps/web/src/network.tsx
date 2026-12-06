import { useState } from "react";
import { checkIpSettings } from "@openstellwerk/protocol";
import { api, type StationState } from "./api";
import { sure } from "./confirm";

type Run = (p: Promise<unknown>) => Promise<void>;
type Triple = { ip: string; mask: string; gateway: string };
interface NetworkInfo {
  raw: string;
  asIs: Triple;
  reversed: Triple;
  mac?: string;
  verifiedOrder?: "asIs" | "reversed";
  writeEnabled?: boolean;
}
interface WriteResult { acknowledged: boolean; message: string; readBack?: NetworkInfo }

/** Read-only view of the command station's network settings (maintenance channel, UDP 34472). */
export function NetworkTab({ state, run }: { state: StationState; run: Run }) {
  const [info, setInfo] = useState<NetworkInfo>();
  const [busy, setBusy] = useState(false);
  const read = () => {
    setBusy(true);
    setInfo(undefined); setResult(undefined);
    void run(api<NetworkInfo>("GET", "/api/network").then((i) => { setInfo(i); setForm({ ...(i.verifiedOrder ? i[i.verifiedOrder] : i.asIs) }); setConfirm(""); })).finally(() => setBusy(false));
  };
  const shown = info && (info.verifiedOrder ? info[info.verifiedOrder] : info.asIs);
  const [form, setForm] = useState<Triple>({ ip: "", mask: "", gateway: "" });
  const [confirm, setConfirm] = useState("");
  const [result, setResult] = useState<WriteResult>();
  const problems = checkIpSettings(form);
  const changed = !!shown && (form.ip !== shown.ip || form.mask !== shown.mask || form.gateway !== shown.gateway);
  const startEdit = () => { if (shown) { setForm({ ...shown }); setConfirm(""); setResult(undefined); } };
  const write = async () => {
    if (!await sure(`Wirklich ändern?\n\nIP-Adresse: ${form.ip}\nSubnetz-Maske: ${form.mask}\nGateway: ${form.gateway}\n\nEine falsche Einstellung macht die Zentrale im Netz unerreichbar.`)) return;
    setBusy(true);
    void run(api<WriteResult>("POST", "/api/network", { ...form, confirm }).then(setResult)).finally(() => setBusy(false));
  };

  return (
    <section>
      <h2>Netzwerkeinstellungen der Zentrale</h2>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Netzwerkstatus">
        <table>
          <tbody>
            <tr><th>Verbunden über</th><td>{state.host}</td></tr>
            <tr><th>Typ</th><td>{state.hw?.hwName}</td><th>Seriennummer</th><td>{state.serial}</td></tr>
          </tbody>
        </table>
      </div>
      <div className="row">
        <button disabled={busy} onClick={read}>{busy ? "Lese …" : "Einstellungen aus der Zentrale lesen"}</button>
      </div>
      {info && shown && (
        <>
          <table className="grid">
            <tbody>
              <tr><th>IP-Adresse</th><td>{shown.ip}</td></tr>
              <tr><th>Subnetz-Maske</th><td>{shown.mask}</td></tr>
              <tr><th>Standard-Gateway</th><td>{shown.gateway}</td></tr>
              {info.mac && <tr><th>MAC-Adresse</th><td>{info.mac}</td></tr>}
            </tbody>
          </table>
          {info.verifiedOrder
            ? <p className="hint">Die gelesene IP stimmt mit der Adresse überein, über die du verbunden bist – die Anzeige ist damit plausibilisiert.</p>
            : (
              <div className="error">
                Die gelesene IP passt nicht zur Verbindungsadresse ({state.host}), die Byte-Reihenfolge ist daher unbestätigt.
                Alternative Lesart: {info.reversed.ip} / {info.reversed.mask} / {info.reversed.gateway}. Rohdaten: <code>{info.raw}</code>
              </div>
            )}
        </>
      )}
      {info?.verifiedOrder === "asIs" && (
        <div className="panel">
          <h3>IP-Adresse ändern</h3>
          {!info.writeEnabled ? (
            <p className="hint">
              Das Schreiben ist ausgeschaltet. Der Schreibbefehl ist an echter Hardware noch nicht geprüft; der Betreiber schaltet ihn mit
              <code> OPENSTELLWERK_ALLOW_IP_WRITE=1</code> in der Dienst-Umgebung ein.
            </p>
          ) : (
            <>
              <p className="hint">Eine falsche IP, Maske oder ein falsches Gateway macht die Zentrale im Netz unerreichbar. Werks-IP laut Wartungsprogramm: 192.168.0.111.</p>
              <div className="row">
                <label>IP-Adresse <input value={form.ip} onFocus={startEdit} onChange={(e) => setForm({ ...form, ip: e.target.value })} inputMode="decimal" /></label>
                <label>Subnetz-Maske <input value={form.mask} onChange={(e) => setForm({ ...form, mask: e.target.value })} inputMode="decimal" /></label>
                <label>Gateway <input value={form.gateway} onChange={(e) => setForm({ ...form, gateway: e.target.value })} inputMode="decimal" /></label>
              </div>
              {changed && problems.length > 0 && <div className="error">{problems.map((p) => <div key={p}>{p}</div>)}</div>}
              <div className="row">
                <label>Zur Bestätigung die neue IP-Adresse eintippen <input value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={form.ip} /></label>
                <button className="danger" disabled={busy || !changed || problems.length > 0 || confirm.trim() !== form.ip} onClick={write}>In die Zentrale schreiben</button>
              </div>
              {result && (
                <div className={result.readBack ? "hint" : "error"}>
                  {result.message}
                  {result.readBack && <> Zentrale meldet jetzt {result.readBack.asIs.ip} / {result.readBack.asIs.mask} / {result.readBack.asIs.gateway}. Danach unter Verbindung die neue Adresse eintragen.</>}
                </div>
              )}
            </>
          )}
        </div>
      )}
      <p className="hint">
        Das Lesen ist an echter Hardware geprüft. Die Abfrage nutzt den Wartungsport UDP 34472 und ist an einer z21 start (Firmware 1.43) im Heimnetz geprüft.
        Die Zentrale antwortet nur auf Anfragen, die von genau diesem Port kommen. Ist der Port auf dem Rechner belegt, meldet die Abfrage das.
      </p>
    </section>
  );
}
