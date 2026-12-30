import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import { UiIcon } from "./ui-icon";

const OWN = new Set(["localhost", "127.0.0.1", "[::1]"]);
const isOwn = (origin: string) => OWN.has(new URL(origin).hostname);

/** Adressen für das Handy: die der Seite selbst, auf dem eigenen Rechner („localhost“) die des Servers. */
export const phoneUrls = (origin: string, fromServer: string[]): string[] => (isOwn(origin) ? fromServer : [origin]);

/** Dunkle Module eines QR-Codes als ein SVG-Pfad, `margin` Module Rand. */
export function qrPath(size: number, dark: (row: number, col: number) => boolean, margin: number): string {
  let d = "";
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (dark(r, c)) d += `M${c + margin} ${r + margin}h1v1h-1z`;
  return d;
}

const MARGIN = 4;

function QrCode({ text }: { text: string }) {
  const [code, setCode] = useState<{ size: number; path: string }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    // erst beim Öffnen laden: Die meisten brauchen den Code nur einmal
    import("qrcode-generator").then(({ default: qrcode }) => {
      const qr = qrcode(0, "M");
      qr.addData(text);
      qr.make();
      const size = qr.getModuleCount();
      if (alive) setCode({ size: size + 2 * MARGIN, path: qrPath(size, (r, c) => qr.isDark(r, c), MARGIN) });
    }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [text]);
  if (failed) return <p className="hint warn">Der Code ließ sich nicht laden. Tippe die Adresse auf dem Handy ein.</p>;
  return (
    <svg className="qr" viewBox={`0 0 ${code?.size ?? 1} ${code?.size ?? 1}`} role="img" aria-label={`QR-Code für ${text}`} shapeRendering="crispEdges">
      <rect width="100%" height="100%" fill="#fff" />{code && <path d={code.path} fill="#000" />}
    </svg>
  );
}

/** Knopf „Handy verbinden“: zeigt die Adresse der Oberfläche als QR-Code. Er enthält nur die Adresse, nie Zugangsdaten. */
export function PhoneButton({ emergencyStop }: { emergencyStop?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); requestAnimationFrame(() => trigger.current?.focus()); };
  return (
    <>
      <button ref={trigger} type="button" className="icon-button phone-button" onClick={() => setOpen(true)} aria-label="Handy verbinden" title="Handy verbinden" aria-haspopup="dialog"><UiIcon name="phone" /><span>Handy verbinden</span></button>
      {open && <PhoneDialog close={close} emergencyStop={emergencyStop} />}
    </>
  );
}

function PhoneDialog({ close, emergencyStop }: { close: () => void; emergencyStop?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const origin = window.location.origin;
  const [urls, setUrls] = useState<string[] | undefined>(() => (isOwn(origin) ? undefined : phoneUrls(origin, [])));
  const [chosen, setChosen] = useState(0);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  useLayoutEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  useEffect(() => {
    if (isOwn(origin)) api<{ urls: string[] }>("GET", "/api/access").then((a) => setUrls(phoneUrls(origin, a.urls)), (e) => setError((e as Error).message));
  }, [origin]);
  const url = urls?.[chosen];
  const copy = async () => {
    try { await navigator.clipboard.writeText(url!); setCopied(true); } catch { setError("Kopieren nicht möglich: die Adresse markieren und von Hand kopieren."); }
  };
  return (
    <dialog ref={ref} className="report" onCancel={(event) => { event.preventDefault(); close(); }} aria-labelledby="phone-h">
      <div className="dialog-content phone-dialog">
        <h2 id="phone-h">Handy verbinden</h2>
        {url ? <>
          <p>Mit der Kamera des Handys scannen. Das Handy muss im selben WLAN sein.</p>
          <QrCode text={url} />
          {urls!.length > 1 && <label>Dieser Rechner hat mehrere Adressen. Klappt eine nicht, nimm die nächste.
            <select value={chosen} onChange={(e) => { setChosen(Number(e.target.value)); setCopied(false); }}>{urls!.map((u, i) => <option key={u} value={i}>{u}</option>)}</select></label>}
          <p className="phone-url">{url}</p>
        </> : urls && <p>OpenStellwerk ist gerade nur auf diesem Rechner erreichbar. Entweder ist der Rechner in keinem Netz, oder der Server muss für Handys mit HOST=0.0.0.0 und einem Passwort gestartet werden.</p>}
        {error && <p className="hint warn" role="alert">{error}</p>}
        <div className="row">
          {url && <button type="button" onClick={() => void copy()}>{copied ? "Kopiert" : "Adresse kopieren"}</button>}
          <button type="button" className="active" onClick={close}>Schließen</button>
        </div>
      </div>
      {emergencyStop && <div className="dialog-safety">{emergencyStop}</div>}
    </dialog>
  );
}
