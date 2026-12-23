import { useCallback, useEffect, useRef, useState } from "react";
import type { Scenery } from "@openstellwerk/scenery";
import { api, type StationState } from "./api";
import { sure } from "./confirm";
import { useLighting, useNewest } from "./light-data";

type Run = (p: Promise<unknown>) => Promise<void>;
interface Device { id: string; name: string; kind: string; host: string }
interface Found { name: string; version: string; ledCount: number }

/** Geräteliste mit Adresse, Zustand aus dem Lichtstand und Plan für die Zahl der betroffenen Räume; lädt neu, wenn ein Gerät an- oder abgeht. */
function useDeviceData(state?: StationState) {
  const [again, setAgain] = useState(0);
  // Beides zählt nur hoch, die Summe ist also bei jeder Änderung neu.
  const devices = useNewest<Device[]>("/api/light-devices", state?.lightRev === undefined ? undefined : state.lightRev + again);
  const { scenery, lighting, error } = useLighting(state);
  return { list: devices.value, view: lighting, scenery, error: devices.error ?? error, reload: useCallback(() => setAgain((n) => n + 1), []) };
}

const roomsOf = (s: Scenery | undefined, id: string) => s?.lights.filter((l) => l.output?.type === "wled" && l.output.deviceId === id).length ?? 0;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const EMPTY = { name: "", host: "" };

export function LightDevicesPage({ state, run }: { state?: StationState; run: Run }) {
  const { list: loaded, view, scenery, error, reload } = useDeviceData(state);
  const list = loaded ?? [];
  const [selected, setSelected] = useState<string>();
  const [form, setForm] = useState(EMPTY);
  const [found, setFound] = useState<{ host: string; info?: Found; problem?: string }>();
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const token = useRef(0);
  const fresh = useRef<string>(); // eben angelegt, die Liste kennt es noch nicht
  const [gone, setGone] = useState<string>();
  const current = list.find((d) => d.id === selected);
  // Das gewählte Gerät ist nach einem Neuladen weg (anderswo gelöscht): Auswahl verlassen, Eingaben bleiben für „Neues Gerät“ stehen.
  useEffect(() => {
    if (current && fresh.current === selected) fresh.current = undefined;
    if (selected && loaded && !current && fresh.current !== selected) { setGone(form.name || "Das Gerät"); setSelected(undefined); setFound(undefined); }
  }, [selected, loaded, current, form.name]);
  const live = (id: string) => view?.devices.find((d) => d.id === id);

  const edit = (d?: Device) => { setGone(undefined); setSelected(d?.id); setForm(d ? { name: d.name, host: d.host } : EMPTY); setFound(undefined); };
  const probe = async (): Promise<boolean> => {
    const host = form.host.trim();
    const mine = ++token.current;
    setChecking(true);
    try { const info = await api<Found>("POST", "/api/light-devices/test", { host }); if (mine === token.current) setFound({ host, info }); return true; }
    catch (e) { if (mine === token.current) setFound({ host, problem: (e as Error).message }); return false; }
    finally { if (mine === token.current) setChecking(false); }
  };
  /** Bis zum Ende gesperrt: Sonst träfe die Antwort auf ein inzwischen gewähltes anderes Gerät. */
  const save = async () => { setSaving(true); try { await store(); } finally { setSaving(false); } };
  const store = async () => {
    if (!form.host.trim()) { setFound({ host: "", problem: "Bitte eine Adresse eintragen." }); return; }
    const ok = found?.host === form.host.trim() && found.info ? true : await probe();
    if (!ok && !await sure("Dort antwortet kein WLED. Das Gerät trotzdem speichern?")) return;
    await run(api<Device>(selected ? "PUT" : "POST", selected ? `/api/light-devices/${selected}` : "/api/light-devices", { name: form.name, host: form.host.trim() }).then((d) => { fresh.current = d.id; setSelected(d.id); reload(); }));
  };
  const remove = async () => {
    if (!current) return;
    const n = roomsOf(scenery, current.id);
    const text = !scenery ? `Gerät „${current.name}“ löschen? Der Plan konnte nicht geladen werden, wie viele Räume damit verbunden sind, ist unbekannt. Verbundene Räume zeigen danach „Gerät fehlt“.` : n === 0 ? `Gerät „${current.name}“ löschen?` : `Gerät „${current.name}“ löschen? ${plural(n, "Raum ist", "Räume sind")} damit verbunden. ${n === 1 ? "Er behält seinen Anschluss und zeigt" : "Sie behalten ihren Anschluss und zeigen"} „Gerät fehlt“, bis du ein anderes Gerät wählst.`;
    if (await sure(text)) await run(api("DELETE", `/api/light-devices/${current.id}`).then(() => { edit(); reload(); }));
  };

  return (
    <section className="drive">
      <aside className="panel locos">
        <h2>Lichtgeräte</h2>
        {error && <p className="hint warn" role="alert">Die Geräte konnten nicht geladen werden: {error}</p>}
        <ul className="loco-list">
          {!error && list.length === 0 && <li className="empty">Noch kein Gerät eingerichtet.</li>}
          {list.map((d) => {
            const v = live(d.id);
            return (
              <li key={d.id}>
                <button className={`loco-item ${selected === d.id ? "active" : ""}`} disabled={saving} onClick={() => edit(d)}>
                  <span className={`dot ${v?.online ? "ok" : "bad"}`} aria-hidden="true" />
                  <span className="meta">
                    <strong>{d.name}</strong>
                    <small>{d.host} · {v?.online ? `erreichbar${v.ledCount !== undefined ? `, ${v.ledCount} LEDs` : ""}${v.version ? `, WLED ${v.version}` : ""}` : v?.message ?? "nicht erreichbar"}</small>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <button disabled={saving} onClick={() => edit()}>+ Neues Gerät</button>
      </aside>

      <fieldset className="controls" disabled={saving}>
        <div className="panel">
          <h2>{selected ? "Gerät bearbeiten" : "Neues Gerät"}</h2>
          <div className="form">
            <label>Name <input value={form.name} maxLength={40} placeholder="z. B. Stadt" onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label>Adresse <input value={form.host} placeholder="192.168.178.60" autoComplete="off" autoCapitalize="none" onChange={(e) => { token.current++; setChecking(false); setForm({ ...form, host: e.target.value }); }} /></label>
          </div>
          <div className="row">
            <button disabled={checking || !form.host.trim()} onClick={() => void probe()}>{checking ? "Prüft …" : "Prüfen"}</button>
            <button className="active" disabled={checking} onClick={() => void save()}>{saving ? "Speichert …" : "Speichern"}</button>
            {current && <button className="danger" disabled={!scenery && !error} title={!scenery && !error ? "Der Plan wird noch geladen" : undefined} onClick={() => void remove()}>Löschen</button>}
          </div>
          {gone && <p className="hint warn" role="alert">„{gone}“ wurde inzwischen gelöscht. Speichern legt ein neues Gerät an.</p>}
          {found?.info && found.host === form.host.trim() && (
            <p className="hint" role="status">
              Gefunden: WLED „{found.info.name}“, Version {found.info.version}, {found.info.ledCount} LEDs.{" "}
              {form.name.trim() !== found.info.name && <button type="button" onClick={() => setForm({ ...form, name: found.info!.name })}>„{found.info.name}“ als Namen übernehmen</button>}
            </p>
          )}
          {found?.problem && found.host === form.host.trim() && <p className="hint warn" role="alert">{found.problem}</p>}
          {current && <p className="hint">Wird die Adresse geändert, bleibt das Gerät dasselbe: Die verbundenen Räume ({scenery ? roomsOf(scenery, current.id) : "…"}) bleiben angeschlossen.</p>}
          <p className="hint">Ein ESP mit WLED. Räume werden im Plan mit einem Gerät und LED-Nummern verbunden („Plan bearbeiten“).</p>
        </div>
      </fieldset>
    </section>
  );
}
