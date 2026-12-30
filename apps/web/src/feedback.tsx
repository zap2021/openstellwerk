import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import { UiIcon } from "./ui-icon";
import { buildReport, dropOldUsageTrail } from "./feedback-report";

interface FeedbackStatus { enabled: boolean; repo: string; baseUrl: string }

/** Knopf „Problem melden“ in der Kopfzeile: öffnet den Dialog, in dem der Text vor dem Senden zu sehen ist. */
export function ReportButton({ by, emergencyStop }: { by?: string; emergencyStop?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(dropOldUsageTrail, []);
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  return (
    <>
      <button ref={trigger} type="button" className="icon-button" onClick={() => setOpen(true)} aria-label="Problem melden"
        title="Problem melden" aria-haspopup="dialog"><UiIcon name="report" /><span>Problem melden</span></button>
      {open && <ReportDialog by={by} close={close} emergencyStop={emergencyStop} />}
    </>
  );
}

export function ReportDialog({ by, close, emergencyStop }: { by?: string; close: () => void; emergencyStop?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<FeedbackStatus>();
  const [kind, setKind] = useState<"bug" | "idea">("bug");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [withName, setWithName] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<{ number: number; url: string }>();
  const [copied, setCopied] = useState(false);

  useLayoutEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  useEffect(() => {
    api<FeedbackStatus>("GET", "/api/feedback").then(setStatus, () => setStatus({ enabled: false, repo: "", baseUrl: "" }));
  }, []);

  const body = useMemo(() => buildReport(description, withName ? by : undefined), [description, withName, by]);

  const send = async () => {
    setBusy(true); setError(undefined);
    try { setDone(await api<{ number: number; url: string }>("POST", "/api/feedback", { kind, title, body })); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(`${title}\n\n${body}`); setCopied(true); } catch { setError("Kopieren nicht möglich: den Text in der Vorschau markieren und von Hand kopieren."); }
  };

  const titleOk = title.trim().length >= 5;
  return (
    <dialog ref={ref} className="report" onCancel={(event) => { event.preventDefault(); close(); }} aria-labelledby="report-h">
      <form onSubmit={(e) => e.preventDefault()} className="report-form dialog-content">
        <h2 id="report-h">Problem melden</h2>
        {done ? (
          <>
            <p>Danke, die Meldung ist angelegt: <a href={done.url} target="_blank" rel="noreferrer">Issue #{done.number}</a>.</p>
            <div className="row"><button type="button" className="active" onClick={close}>Schließen</button></div>
          </>
        ) : (
          <>
            <div className="row tight" role="radiogroup" aria-label="Art der Meldung">
              <label className="check"><input type="radio" name="kind" checked={kind === "bug"} onChange={() => setKind("bug")} /> Fehler</label>
              <label className="check"><input type="radio" name="kind" checked={kind === "idea"} onChange={() => setKind("idea")} /> Wunsch</label>
            </div>
            <label>Titel <input value={title} maxLength={140} onChange={(e) => setTitle(e.target.value)} placeholder="Kurz: was geht nicht?" autoFocus /></label>
            <label>Beschreibung <textarea value={description} rows={5} onChange={(e) => setDescription(e.target.value)} placeholder="Was hast du gemacht, was ist passiert, was hast du erwartet? Nenne bitte die Seite und die Version, falls es darauf ankommt." /></label>
            {by && <label className="check"><input type="checkbox" checked={withName} onChange={(e) => setWithName(e.target.checked)} /> Meinen Namen als Absender angeben</label>}
            <label>Vorschau: genau das wird gesendet <textarea className="preview" value={body} readOnly rows={5} /></label>
            {status && !status.enabled && <p className="hint warn">Zum Senden fehlt ein Zugriffstoken (OPENSTELLWERK_FEEDBACK_TOKEN, siehe README). Du kannst den Text kopieren und selbst als Issue anlegen.</p>}
            {status?.enabled && <p className="hint">Wird als Issue in {status.repo} auf {status.baseUrl.replace(/^https?:\/\//, "")} angelegt.</p>}
            {error && <p className="hint warn" role="alert">{error}</p>}
            <div className="row">
              <button type="button" className="active" disabled={busy || !titleOk || !status?.enabled} onClick={() => void send()}>{busy ? "Sende …" : "Senden"}</button>
              <button type="button" onClick={() => void copy()} disabled={!titleOk}>{copied ? "Kopiert" : "Text kopieren"}</button>
              <button type="button" onClick={close}>Abbrechen</button>
            </div>
          </>
        )}
      </form>
      {emergencyStop && <div className="dialog-safety">{emergencyStop}</div>}
    </dialog>
  );
}
