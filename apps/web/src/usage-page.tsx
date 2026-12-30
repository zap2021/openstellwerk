import { useEffect, useState } from "react";
import { api } from "./api";
import { ifSure } from "./confirm";
import { GROUPS, isSwitchBack, summarize, type Group, type UsageDays } from "./usage";

type Run = (p: Promise<unknown>) => Promise<void>;
interface View { enabled: boolean; days: UsageDays }
const percent = (part: number, all: number) => (all ? `${Math.round((part / all) * 100)} %` : "–");
const some = (n: number) => (n ? n.toLocaleString("de-DE") : "–");

/** Nutzung: welche Bedienelemente wie oft, auf welchem Gerät. Nur Tagessummen, nur auf diesem Server. */
export function UsagePage({ run, demo }: { run: Run; demo?: boolean }) {
  const [view, setView] = useState<View>();
  const [failed, setFailed] = useState<string>();
  const [span, setSpan] = useState(30);
  const load = () => api<View>("GET", "/api/usage").then((v) => { setView(v); setFailed(undefined); }, (e: Error) => setFailed(e.message));
  useEffect(() => { void load(); const h = setInterval(() => { void load(); }, 15_000); return () => clearInterval(h); }, []);
  if (!view) return <p className={failed ? "hint warn" : "hint"}>{failed ?? "Lade …"}</p>;
  const { rows, total, days } = summarize(view.days, span);
  const sum = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + pick(r), 0);
  return (
    <div className="panel">
      <div className="head">
        <h2>Nutzung</h2>
        <button type="button" disabled={Object.keys(view.days).length === 0} onClick={() => ifSure("Alle gezählten Nutzungsdaten löschen?", () => run(api<View>("DELETE", "/api/usage").then(setView)))}>Löschen</button>
      </div>
      <label className="check"><input type="checkbox" checked={view.enabled} onChange={(e) => void run(api<View>("PUT", "/api/usage", { enabled: e.target.checked }).then(setView))} /> Benutzung der Bedienelemente zählen</label>
      <p className="hint">
        Gespeichert werden nur Tagessummen je Bedienelement und Geräteart, ohne Benutzer, Uhrzeit oder Eingaben. Sie bleiben auf diesem Server und verfallen nach 90 Tagen.
        {demo ? " In der Demo wird nicht gezählt." : view.enabled ? " Neue Zahlen erscheinen nach etwa einer Minute." : ""}
      </p>
      <label>Zeitraum <select value={span} onChange={(e) => setSpan(Number(e.target.value))}><option value={7}>7 Tage</option><option value={30}>30 Tage</option><option value={90}>90 Tage</option></select></label>
      {rows.length === 0 ? <p className="hint">Noch keine Zahlen{view.enabled ? "" : ". Schalte die Zählung oben ein"}.</p> : (
        <>
          <dl className="usage-sums">
            {([1, 2, 3] as Group[]).map((g) => <div key={g}><dt>{GROUPS[g]}</dt><dd>{percent(sum((r) => (r.group === g ? r.n : 0)), total)}</dd></div>)}
            <div><dt>Wechsel Lok / Stellwerk</dt><dd>{some(sum((r) => (isSwitchBack(r.key) ? r.n : 0)))}</dd></div>
            <div><dt>Erst nach Rollen</dt><dd>{percent(sum((r) => r.scrolled), total)}</dd></div>
          </dl>
          <p className="hint">{total.toLocaleString("de-DE")} Bedienungen an {days} {days === 1 ? "Tag" : "Tagen"}. Selten benutzt heißt nicht unwichtig: Nothalt und Lok-Nothalt müssen immer erreichbar bleiben.</p>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Nutzung je Bedienelement">
            <table className="usage">
              <thead><tr><th scope="col">Bedienelement</th><th scope="col">Bereich</th><th scope="col">Gesamt</th><th scope="col">Handy</th><th scope="col">Tablet</th><th scope="col">PC</th><th scope="col">Nach Rollen</th><th scope="col">Vermutlich Fehlgriff</th></tr></thead>
              <tbody>{rows.map((r) => <tr key={r.key}><th scope="row">{r.label}</th><td>{GROUPS[r.group]}</td>{[r.n, r.handy, r.tablet, r.pc, r.scrolled, r.slips].map((n, i) => <td key={i}>{some(n)}</td>)}</tr>)}</tbody>
            </table>
          </div>
          <p className="hint">Als Fehlgriff gilt, was innerhalb von drei Sekunden zurückgenommen wird: großer Reglersprung und dann Stopp, dieselbe Weiche oder Richtung zurück, gleich eine andere Lok oder Seite. Das ist eine Vermutung, kein Beweis.</p>
        </>
      )}
    </div>
  );
}
