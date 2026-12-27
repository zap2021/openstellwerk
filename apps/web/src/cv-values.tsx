import { useEffect, useState } from "react";
import { api, type StationState } from "./api";
import { sure } from "./confirm";

type Run = (p: Promise<unknown>) => Promise<void>;
type Values = Record<number, number>;

const NAMES: Record<number, string> = {
  1: "Adresse", 2: "Anfahrspannung", 3: "Anfahrverzögerung", 4: "Bremsverzögerung", 5: "Höchstgeschwindigkeit", 6: "Mittelgeschwindigkeit", 7: "Version", 8: "Hersteller",
  17: "lange Adresse", 18: "lange Adresse", 19: "Mehrfachtraktion", 27: "Bremsarten", 28: "RailCom", 29: "Grundeinstellung",
};
const BASIC = Object.keys(NAMES).map(Number);
/* wie in apps/server/src/cv-profiles.ts; der Server prüft selbst noch einmal */
const ADDRESS = new Set([1, 17, 18, 19, 29]);
const FIXED = new Set([7, 8, 15, 16, 31, 32]);

/** „33-46, 112“ → Nummern; leer → keine, undefined bei Tippfehlern oder CVs, die hier nicht gehen (257 bis 512). */
export function parseCvRanges(text: string): number[] | undefined {
  const out = new Set<number>();
  for (const part of text.replace(/\s*[-–]\s*/g, "-").split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(part);
    if (!m) return undefined;
    const from = Number(m[1]), to = Number(m[2] ?? m[1]);
    if (from < 1 || to > 1024 || to < from || (to > 256 && from <= 512)) return undefined;
    for (let cv = from; cv <= to; cv++) out.add(cv);
  }
  return [...out].sort((a, b) => a - b);
}

/** Adresse, auf die ein Decoder mit diesen Werten hört; undefined, wenn dafür CVs fehlen. */
export function decoderAddress(v: Values): number | undefined {
  if (v[29] === undefined) return undefined;
  if (!(v[29] & 0x20)) return v[1];
  return v[17] === undefined || v[18] === undefined ? undefined : ((v[17] & 0x3f) << 8) | v[18];
}

export interface CvRow { cv: number; name?: string; saved?: number; read?: number; differs: boolean; kind: "plain" | "address" | "fixed" }

export function cvRows(saved: Values, read: Values): CvRow[] {
  return [...new Set([...Object.keys(saved), ...Object.keys(read)].map(Number))].sort((a, b) => a - b).map((cv) => ({
    cv, name: NAMES[cv], saved: saved[cv], read: read[cv],
    differs: saved[cv] !== undefined && read[cv] !== undefined && saved[cv] !== read[cv],
    kind: FIXED.has(cv) ? "fixed" : ADDRESS.has(cv) ? "address" : "plain",
  }));
}

/** Karte in den Lok-Einstellungen: CV-Werte lesen, sichern, vergleichen und zurückspielen. */
export function CvValues({ addr, state, run }: { addr: number; state: StationState; run: Run }) {
  const url = `/api/cv-profiles/${addr}`;
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState<{ values: Values; savedAt: number }>();
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [track, setTrack] = useState<"prog" | "main">("prog");
  const [basic, setBasic] = useState(true);
  const [more, setMore] = useState("");
  const [withAddress, setWithAddress] = useState(false);
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set());

  useEffect(() => {
    if (!open) return;
    let alive = true;
    api<{ values: Values; savedAt: number }>("GET", url).then((p) => { if (alive) { setProfile(p); setLoadError(undefined); } }, (e) => { if (alive) { setProfile(undefined); setLoadError((e as Error).message); } });
    return () => { alive = false; };
  }, [open, url, attempt]);

  const job = state.cvJob;
  const mine = job?.address === addr ? job : undefined;
  const busy = job?.running === true;
  const saved = profile?.values ?? {};
  const read = mine?.values ?? {};
  const rows = cvRows(saved, read);
  const extra = parseCvRanges(more);
  const cvs = extra && [...new Set([...(basic ? BASIC : []), ...extra])].sort((a, b) => a - b);
  const writable = (r: CvRow) => r.differs && (r.kind === "plain" || (r.kind === "address" && withAddress));
  const chosen = rows.filter((r) => writable(r) && !skipped.has(r.cv)).map((r) => r.cv);
  const addressDiffers = rows.some((r) => r.differs && r.kind === "address");
  const found = decoderAddress(read);
  const foreign = found !== undefined && found !== addr;
  const hasSaved = Object.keys(saved).length > 0, hasRead = Object.keys(read).length > 0;

  const save = async () => {
    if (foreign && !await sure(`Der gelesene Decoder hat die Adresse ${found}, diese Seite gehört zu Lok ${addr}. Seine Werte trotzdem für Lok ${addr} sichern?`)) return;
    const lost = rows.filter((r) => r.differs).length;
    // Nach einem Reset wären sonst genau die Werte weg, die man zurückspielen will
    if (lost && !await sure(`${lost === 1 ? "1 gesicherter Wert weicht" : `${lost} gesicherte Werte weichen`} vom Decoder ab und ${lost === 1 ? "wird" : "werden"} überschrieben. Willst du stattdessen den alten Stand zurückspielen, brich hier ab.`)) return;
    void run(api<{ values: Values; savedAt: number }>("PUT", url, { values: read, savedAt: profile?.savedAt }).then(setProfile, (e) => { setAttempt((n) => n + 1); throw e; }));
  };
  const write = async () => {
    const address = withAddress && chosen.some((cv) => ADDRESS.has(cv));
    if (!await sure(`${chosen.length === 1 ? "1 CV-Wert" : `${chosen.length} CV-Werte`} in den Decoder auf dem Programmiergleis schreiben? Dort darf nur Lok ${addr} stehen.${address ? " Auch die Adresse wird geändert; CV 19 und 29 werden danach mitgeschrieben, weil manche Decoder sie dabei verstellen." : ""}`)) return;
    void run(api("POST", `${url}/write`, { cvs: chosen, withAddress }));
  };
  const remove = async () => { if (await sure(`Die gesicherten CV-Werte von Lok ${addr} löschen? Der Decoder bleibt unverändert.`)) void run(api("DELETE", url).then(() => setProfile({ values: {}, savedAt: 0 }))); };

  return (
    <details className="set-card set-expert cv-values" onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}>
      <summary><h3>CV-Werte</h3><span className="hint">Einstellungen des Decoders sichern und nach einem Reset zurückspielen</span></summary>
      <div className="row" role="group" aria-label="Gleis zum Lesen">
        <button type="button" className={track === "prog" ? "active" : ""} aria-pressed={track === "prog"} onClick={() => setTrack("prog")}>Programmiergleis</button>
        <button type="button" className={track === "main" ? "active" : ""} aria-pressed={track === "main"} onClick={() => setTrack("main")}>Hauptgleis (RailCom)</button>
      </div>
      <p className="hint">{track === "prog" ? "Auf dem Programmiergleis darf nur diese Lok stehen. Die übrige Anlage hat dabei keinen Strom, schalte die Gleisspannung danach wieder ein." : "Liest die Lok auf der Anlage. Der Decoder muss RailCom können, und in ihm und der Zentrale muss es eingeschaltet sein."}</p>
      <div className="row">
        <label className="check"><input type="checkbox" checked={basic} onChange={(e) => setBasic(e.target.checked)} /> Wichtige CVs</label>
        <label>Weitere <input value={more} placeholder="z. B. 33-46, 112" onChange={(e) => setMore(e.target.value)} /></label>
        <button type="button" disabled={busy || !cvs?.length} onClick={() => { setSkipped(new Set()); void run(api("POST", `${url}/read`, { track, cvs })); }}>Lesen</button>
      </div>
      {!extra && <p className="hint warn">Nummern von 1 bis 1024, getrennt durch Komma, Bereiche mit Bindestrich. 257 bis 512 gehen hier nicht.</p>}

      {busy && <div className="scan">
        <span>{mine ? (mine.kind === "read" ? "CVs werden gelesen" : "CVs werden zurückgespielt") : `Gerade werden CVs von Lok ${job.address} bearbeitet`} · {job.done} von {job.total}</span>
        <progress aria-label="Fortschritt" max={job.total} value={job.done} />
        <div className="row tight"><button type="button" onClick={() => void run(api("POST", "/api/cv-profiles/stop"))}>Abbrechen</button></div>
      </div>}
      {!busy && mine?.error && <p className="hint warn" role="alert">{mine.error}</p>}
      {!busy && mine?.kind === "write" && <p className="hint" role="status">{mine.written.length ? `Geschrieben und bestätigt: CV ${mine.written.join(", ")}.` : mine.error ? "Es wurde nichts bestätigt geschrieben." : "Nichts zu schreiben, die Werte stimmen schon."}</p>}
      {!busy && mine && Object.keys(mine.failed).length > 0 && <p className="hint warn">{Object.entries(mine.failed).map(([cv, t]) => `CV ${cv}: ${t}`).join("; ")}</p>}

      {!busy && mine && mine.open.length > 0 && <p className="hint warn">Nicht mehr versucht: CV {mine.open.join(", ")}</p>}
      {!busy && foreign && <p className="hint warn">Der gelesene Decoder hat die Adresse {found}, diese Seite gehört zu Lok {addr}. {found === 3 ? "Nach einem Reset ist das normal, sonst steht" : "Vielleicht steht"} die falsche Lok auf dem Gleis.</p>}
      {loadError && <div className="row" role="alert"><span className="warn">Die gesicherten Werte ließen sich nicht laden: {loadError}</span><button type="button" onClick={() => setAttempt((n) => n + 1)}>Noch einmal laden</button></div>}

      {rows.length > 0 && <div className="table-scroll"><table className="grid">
        <thead><tr><th><span className="sr-only">Zurückspielen</span></th><th>CV</th><th>Bedeutung</th><th>Gesichert</th><th>Im Decoder</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.cv} className={r.differs ? "differs" : ""}>
            <td>{writable(r) && <input type="checkbox" aria-label={`CV ${r.cv} zurückspielen`} checked={!skipped.has(r.cv)} onChange={(e) => { const s = new Set(skipped); if (e.target.checked) s.delete(r.cv); else s.add(r.cv); setSkipped(s); }} />}</td>
            <td>{r.cv}</td><td>{r.name ?? ""}</td><td>{r.saved ?? "–"}</td><td>{r.read ?? "–"}{r.differs && <small> weicht ab</small>}</td>
          </tr>
        ))}</tbody>
      </table></div>}
      {profile && profile.savedAt > 0 && <p className="hint">Gesichert am {new Date(profile.savedAt).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" })}</p>}
      {hasSaved && hasRead && saved[8] === undefined && <p className="hint">Zurückspielen geht erst, wenn auch CV 8 (Hersteller) gesichert ist: Hersteller und Adresse schützen davor, die falsche Lok zu beschreiben.</p>}
      {addressDiffers && <label className="check"><input type="checkbox" checked={withAddress} onChange={(e) => setWithAddress(e.target.checked)} /> Auch die Adresse zurückspielen (nach einem Reset nötig)</label>}
      <div className="row">
        {hasRead && <button type="button" className={hasSaved ? "" : "active"} disabled={busy || !profile} onClick={() => void save()}>Gelesene Werte sichern</button>}
        {hasSaved && hasRead && <button type="button" disabled={busy || !chosen.length || saved[8] === undefined} onClick={() => void write()}>{chosen.length ? `Zurückspielen (${chosen.length})` : "Zurückspielen"}</button>}
        {hasSaved && <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>Gesicherte Werte löschen</button>}
      </div>
    </details>
  );
}
