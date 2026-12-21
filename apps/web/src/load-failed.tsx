/** Laden fehlgeschlagen: sagen und neu versuchen lassen, statt eine leere Liste zu zeigen. */
export function LoadFailed({ what, reason, retry }: { what: string; reason: string; retry: () => void }) {
  return (
    <div className="panel" role="alert">
      <p className="hint warn">{what} konnten nicht geladen werden: {reason}</p>
      <div className="row"><button type="button" onClick={retry}>Erneut laden</button></div>
    </div>
  );
}
