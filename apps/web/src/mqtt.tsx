import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { sure } from "./confirm";
import { dateTime } from "./system";
import { useUnsaved } from "./unsaved";

type Run = (p: Promise<unknown>) => Promise<void>;
type Mode = "off" | "local" | "lan";

/** Spiegel von apps/server/src/mqtt-broker.ts. */
interface Mark { topic: string; at: number; tooBig?: true; tooFast?: true }
interface Device { name: string; kind: string; online: boolean; address?: string; since?: number; last?: Mark; refused?: Mark }
interface MqttView {
  mode: Mode; port: number; running: boolean; problem?: string; addresses: string[];
  denied?: { name: string; address: string; at: number };
  external?: { url: string; connected: boolean; problem?: string };
  devices: Device[];
}
interface Secret { name: string; password: string }

const MODES: [Mode, string, string][] = [
  ["off", "Aus", "Kein Modul kann sich anmelden."],
  ["local", "Nur dieser Rechner", "Nur Programme auf dem Rechner, auf dem OpenStellwerk läuft, können sich anmelden."],
  ["lan", "Heimnetz", "Auch andere Geräte in deinem Netz können sich anmelden."],
];
const NAME = /^[a-z0-9_-]{1,32}$/;

/** Adressen, die man am Gerät einträgt; die wahrscheinlichste zuerst. */
export const brokerAddresses = ({ mode, addresses }: Pick<MqttView, "mode" | "addresses">): string[] => (mode === "local" ? ["127.0.0.1"] : mode === "lan" ? addresses : []);

export function refusedText(name: string, { topic, tooBig, tooFast }: Mark): string {
  if (tooBig) return "Eine Meldung war zu groß und wurde verworfen. Erlaubt sind 64 kB je Meldung.";
  if (tooFast) return "Meldungen kamen zu oft, ein Teil wurde verworfen. Erlaubt sind 20 in der Sekunde.";
  return `Das Thema „${topic}“ gehört nicht zu diesem Zugang und wurde abgelehnt. Seine Themen beginnen mit „openstellwerk/vision/${name}/“. Prüfe den Namen und das Thema in den Einstellungen des Geräts.`;
}

/** Sendet das Gerät seit 5 s nach dem Fehler richtig, ist er wohl behoben. Sofort wäre falsch: Manches Gerät sendet abwechselnd Richtiges und Falsches. */
export const isPast = (refused: Mark, last?: Mark) => !!last && last.at - refused.at > 5000;

/** Abfragen überholen einander. `ask` beginnt eine und gibt zurück, womit sie am Ende fragt, ob ihr Ergebnis noch gilt; `outdate` verwirft alle laufenden. */
export function inOrder() {
  let asked = 0, shown = 0;
  return {
    ask: () => { const mine = ++asked; return () => { if (mine <= shown) return false; shown = mine; return true; }; },
    outdate: () => { shown = asked; },
  };
}

/** Beim Warten nicht `disabled`: Der Knopf verlöre den Fokus, und mit der Tastatur begänne man wieder oben. */
export const waiting = (yes: boolean) => ({ "aria-disabled": yes || undefined });
/** Rückfrage; kehrt erst zurück, wenn der Dialog den Fokus zurückgegeben hat, sonst nähme er ihn danach dem Kasten weg. */
export const agreed = async (message: string) => { const yes = await sure(message); await new Promise((r) => setTimeout(r, 50)); return yes; };

/** Feld zum Abschreiben und Kopieren; ohne HTTPS gibt es `navigator.clipboard` nicht, dann kopiert der Browser die Auswahl. */
function CopyField({ label, value }: { label: string; value: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<{ value: string; ok: boolean }>();
  const shown = result?.value === value ? result : undefined;
  useEffect(() => {
    if (!result?.ok) return;
    const h = setTimeout(() => setResult(undefined), 3000);
    return () => clearTimeout(h);
  }, [result]);
  const copy = async () => {
    let ok = true;
    try { await navigator.clipboard.writeText(value); } catch {
      const before = document.activeElement;
      input.current?.select();
      ok = document.execCommand("copy");
      if (ok && before instanceof HTMLElement) before.focus(); // sonst bleibt das Feld markiert, zum Kopieren von Hand
    }
    setResult({ value, ok });
  };
  return (
    <div>
      <label>{label} <input ref={input} readOnly value={value} autoComplete="off" onFocus={(e) => e.target.select()} /></label>
      <button type="button" aria-label={`${label} ${shown?.ok ? "kopiert" : "kopieren"}`} onClick={() => void copy()}>{shown?.ok ? "Kopiert" : "Kopieren"}</button>
      <span className="sr-only" role="status">{shown?.ok ? `${label} kopiert` : ""}</span>
      {shown && !shown.ok && <p className="hint warn" role="alert">Kopieren nicht möglich: Der Text ist markiert, kopiere ihn von Hand.</p>}
    </div>
  );
}

function SecretBox({ secret, view, close }: { secret: Secret; view: MqttView; close: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); heading.current?.scrollIntoView({ block: "nearest" }); }, [secret]);
  const [address, ...others] = brokerAddresses(view);
  return (
    <div className="card mqtt-secret" role="group" aria-label={`Zugangsdaten für ${secret.name}`}>
      <h3 ref={heading} tabIndex={-1}>Zugangsdaten für „{secret.name}“</h3>
      <p>Trag das am Gerät ein und schreib dir das Passwort auf. <strong>Danach lässt es sich nicht mehr anzeigen.</strong></p>
      <div className="form">
        {address && <CopyField label="Adresse" value={address} />}
        <CopyField label="Port" value={String(view.port)} />
        <CopyField label="Benutzername" value={secret.name} />
        <CopyField label="Passwort" value={secret.password} />
      </div>
      {others.length > 0 && <p className="hint">Klappt die Adresse nicht, nimm {others.join(" oder ")}.</p>}
      {view.mode === "off" && <p className="hint warn">Die Anmeldung ist ausgeschaltet. Wähle oben „Nur dieser Rechner“ oder „Heimnetz“, dann steht hier auch die Adresse.</p>}
      <div className="row"><button type="button" onClick={close}>Schließen</button></div>
    </div>
  );
}

/** Nicht verlassen, solange ein Passwort angezeigt wird oder gerade erzeugt wird. */
export const holding = (shown: number, asking: number) => shown > 0 || asking > 0;

/** Verwaltung → MQTT-Zugänge: Wer darf sich von wo anmelden, und was kommt an. */
export function MqttPage({ run }: { run: Run }) {
  const [view, setView] = useState<MqttView>();
  const [error, setError] = useState<string>();
  const [port, setPort] = useState<string>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [secrets, setSecrets] = useState<Secret[]>([]);
  const list = useRef<HTMLHeadingElement>(null);
  const chosen = useRef<HTMLButtonElement>(null);
  /** Laufende Anfragen nach einem Passwort: Die Antwort ist die einzige Gelegenheit, es zu sehen. */
  const [asking, setAsking] = useState(0);
  useUnsaved(holding(secrets.length, asking));
  const [order] = useState(inOrder);
  const load = useCallback(() => {
    const valid = order.ask();
    return api<MqttView>("GET", "/api/mqtt").then((v) => { if (valid()) { setView(v); setError(undefined); } }, (e) => { if (valid()) setError((e as Error).message); });
  }, [order]);
  useEffect(() => {
    void load();
    const h = setInterval(() => { if (!document.hidden) void load(); }, 3000);
    return () => clearInterval(h);
  }, [load]);

  /** Bis zum Ende gesperrt. Was vorher abgefragt wurde, ist danach überholt. */
  const act = async (p: () => Promise<unknown>) => {
    setBusy(true);
    try { await run(p().finally(() => { order.outdate(); return load(); })); } finally { setBusy(false); }
  };
  const configure = async (patch: { mode?: Mode; port?: number }) => {
    if (busy) return;
    const n = view?.devices.filter((d) => d.online).length ?? 0;
    const who = n === 1 ? "Ein Gerät ist verbunden und wird" : `${n} Geräte sind verbunden und werden`;
    const lost = patch.mode === "off" ? "Anmeldung ausschalten?"
      : patch.mode === "local" && view?.mode === "lan" ? "Nur noch diesen Rechner zulassen?"
      : patch.port !== undefined && patch.port !== view?.port ? `Port auf ${patch.port} ändern? Er muss danach auch an jedem Gerät geändert werden.` : undefined;
    if (lost && n && !await agreed(`${lost} ${who} getrennt.`)) return;
    await act(() => api("PUT", "/api/mqtt", patch).then(() => { if (patch.port !== undefined) setPort(undefined); }));
  };
  /** Wie `act`, aber der Schutz vor dem Verlassen gilt schon, bis das Passwort da ist. */
  const ask = async (p: () => Promise<unknown>) => {
    setAsking((n) => n + 1);
    try { await act(p); } finally { setAsking((n) => n - 1); }
  };
  const reveal = (s: Secret) => setSecrets((all) => [s, ...all.filter((x) => x.name !== s.name)]);
  const hide = (n: string) => { setSecrets((all) => all.filter((x) => x.name !== n)); list.current?.focus(); };
  const renew = async (d: Device) => {
    if (!busy && await agreed(`Neues Passwort für „${d.name}“? Das bisherige gilt sofort nicht mehr${d.online ? ", das Gerät wird getrennt" : ""}. Trag danach das neue am Gerät ein.`))
      await ask(() => api<Secret>("POST", `/api/mqtt/devices/${d.name}/password`).then(reveal));
  };
  const remove = async (d: Device) => {
    if (!busy && await agreed(`Zugang „${d.name}“ löschen? ${d.online ? "Das Gerät wird getrennt und" : "Das Gerät"} kann sich nicht mehr anmelden.`))
      await act(() => api("DELETE", `/api/mqtt/devices/${d.name}`).then(() => hide(d.name)));
  };

  const intro = <p className="hint">Module an deiner Anlage, zum Beispiel eine Kamera-Software, melden sich hier bei OpenStellwerk an und schicken ihre Meldungen. Sie nutzen dafür MQTT.</p>;
  const failed = error && <p className="hint warn" role="alert">{view ? "Keine aktuellen Werte" : "Die Seite konnte nicht geladen werden"}: {error}</p>;
  if (!view) return <section>{intro}{failed || <p className="hint" role="status">Lade …</p>}</section>;

  const { external } = view;
  if (external) return (
    <section>
      {intro}{failed}
      <div className="panel">
        <div className="head"><h2>Fremder Broker</h2><span className={`pill ${external.connected ? "on" : "warn"}`}>{external.connected ? "Verbunden" : "Nicht verbunden"}</span></div>
        {external.url && <p>Adresse: <strong className="mqtt-address">{external.url}</strong></p>}
        {external.problem && <p className="hint warn" role="alert">{external.problem}</p>}
        <p className="hint">OpenStellwerk nutzt einen MQTT-Broker, der woanders läuft. Zugänge legst du dort an, nicht hier. Eingestellt ist er am Server mit OPENSTELLWERK_MQTT_URL.</p>
      </div>
    </section>
  );

  const addresses = brokerAddresses(view);
  const typedPort = Number(port ?? view.port), portOk = Number.isInteger(typedPort) && typedPort >= 1024 && typedPort <= 65535;
  const nameOk = NAME.test(name), taken = view.devices.some((d) => d.name === name);
  return (
    <section>
      {intro}{failed}
      <div className="panel">
        <div className="head">
          <h2 id="mqtt-from">Anmelden erlaubt</h2>
          {view.mode !== "off" && <span className={`pill ${view.running ? "on" : "warn"}`} role="status">{view.running ? "Bereit" : view.problem ? "Gestört" : "Startet …"}</span>}
        </div>
        <div className="row" role="group" aria-labelledby="mqtt-from">
          {MODES.map(([id, label]) => <button key={id} type="button" className={view.mode === id ? "active" : ""} ref={view.mode === id ? chosen : undefined} aria-pressed={view.mode === id} {...waiting(busy)} onClick={() => { if (id !== view.mode) void configure({ mode: id }); }}>{label}</button>)}
        </div>
        <p className="hint">{MODES.find(([id]) => id === view.mode)![2]}</p>
        {view.problem && (
          <div className="row" role="alert">
            <span className="hint warn">{view.problem}</span>
            <button type="button" {...waiting(busy)} onClick={() => void configure({ mode: view.mode }).then(() => requestAnimationFrame(() => { if (document.activeElement === document.body) chosen.current?.focus(); }))}>Erneut versuchen</button>
          </div>
        )}
        {addresses.length > 0 && <p>Adresse für die Geräte: <strong className="mqtt-address">{addresses.join(" oder ")}</strong>, Port <strong>{view.port}</strong></p>}
        {view.mode === "lan" && addresses.length === 0 && <p className="hint warn">Dieser Rechner ist gerade in keinem Netz. Andere Geräte erreichen ihn nicht.</p>}
        {view.mode === "lan" && <p className="hint">Die Daten gehen unverschlüsselt durch dein Netz. Verwende die Passwörter von hier nirgends sonst, und gib den Port im Router nie für das Internet frei.</p>}
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (portOk && typedPort !== view.port) void configure({ port: typedPort }); }}>
          <label>Port <input type="number" min={1024} max={65535} required value={port ?? view.port} className={portOk ? "" : "invalid"} aria-invalid={!portOk} aria-describedby="mqtt-port" onChange={(e) => setPort(e.target.value)} /></label>
          <button type="submit" disabled={!portOk} {...waiting(busy || typedPort === view.port)}>Port ändern</button>
          <span id="mqtt-port" className={`hint${portOk ? "" : " warn"}`}>{portOk ? "Üblich ist 1883." : "Erlaubt sind 1024 bis 65535."}</span>
        </form>
      </div>

      <div className="panel">
        <h2 ref={list} tabIndex={-1}>Zugänge</h2>
        {secrets.map((s) => <SecretBox key={s.name} secret={s} view={view} close={() => hide(s.name)} />)}
        {view.denied && <p className="hint warn">Abgewiesen am {dateTime(view.denied.at)}: {view.denied.name ? `„${view.denied.name}“` : "ein Gerät ohne Benutzername"} von {view.denied.address}. Benutzername oder Passwort stimmt nicht.</p>}
        {view.devices.length === 0 && <p className="hint">Noch kein Zugang. Leg für jedes Modul einen eigenen an.</p>}
        <ul className="account-list">
          {view.devices.map((d) => (
            <li className="account-card" key={d.name}>
              <div className="row tight"><strong>{d.name}</strong><span className={`pill ${d.online ? "on" : "off"}`}>{d.online ? "Verbunden" : "Nicht verbunden"}</span></div>
              {d.online && <span className="hint">{d.since ? `Seit ${dateTime(d.since)}, von` : "Von"} {d.address}</span>}
              <span className="hint">{d.last ? `Letzte Meldung: ${dateTime(d.last.at)}` : "Noch keine Meldung, seit der Server läuft"}</span>
              {d.refused && <span className={`hint${isPast(d.refused, d.last) ? "" : " warn"}`}>{isPast(d.refused, d.last) && "Früher: "}{dateTime(d.refused.at)}: {refusedText(d.name, d.refused)}</span>}
              <div className="row tight">
                <button type="button" {...waiting(busy)} aria-label={`Neues Passwort für ${d.name}`} onClick={() => void renew(d)}>Neues Passwort</button>
                <button type="button" className="danger" {...waiting(busy)} aria-label={`${d.name} löschen`} onClick={() => void remove(d)}>Löschen</button>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <form className="panel" onSubmit={(e) => {
        e.preventDefault();
        if (nameOk && !taken && !busy) void ask(() => api<Secret>("POST", "/api/mqtt/devices", { name, kind: "vision" }).then((s) => { reveal(s); setName(""); }));
      }}>
        <h2>Neuer Zugang</h2>
        <div className="account-form">
          <label>Name <input value={name} maxLength={32} placeholder="z. B. kamera" autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby="mqtt-name" onChange={(e) => setName(e.target.value.toLowerCase())} /></label>
          <button type="submit" className="active" disabled={!nameOk || taken} {...waiting(busy)}>Anlegen</button>
        </div>
        <p id="mqtt-name" className={`hint${name && (!nameOk || taken) ? " warn" : ""}`}>{taken ? `Einen Zugang „${name}“ gibt es schon.` : "Erlaubt sind Buchstaben ohne Umlaute, Ziffern, _ und -. Das Passwort denkt sich OpenStellwerk aus."}</p>
      </form>
    </section>
  );
}
