import { useEffect, useRef, useState } from "react";
import { sendEmergencyStop } from "./api";

type Phase = { text: string; warn?: boolean };
const BY_HAND = "Im Zweifel an der Zentrale oder am Handregler anhalten.";
/** Kommt so lange keine Antwort, wird gewarnt, obwohl weiter gesendet wird. */
const SLOW_MS = 1500;

/** Nothalt für alle Loks. Sagt direkt an der Taste, ob er unterwegs, bestätigt oder unsicher ist; drücken geht jederzeit erneut. */
export function EmergencyStop({ available, active }: { /** false: keine Verbindung zur Zentrale */ available: boolean; /** die Zentrale meldet Nothalt */ active: boolean }) {
  const [phase, setPhase] = useState<Phase>();
  const press = useRef(0);
  const slow = useRef<ReturnType<typeof setTimeout>>();
  const gone = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => { press.current++; clearTimeout(slow.current); clearTimeout(gone.current); }, []);
  const stop = () => {
    const mine = ++press.current;
    clearTimeout(slow.current); clearTimeout(gone.current);
    setPhase({ text: "Nothalt wird gesendet …" });
    slow.current = setTimeout(() => setPhase({ text: `Noch keine Bestätigung! ${BY_HAND}`, warn: true }), SLOW_MS);
    const done = (p: Phase) => { if (mine !== press.current) return; clearTimeout(slow.current); setPhase(p); if (!p.warn) gone.current = setTimeout(() => setPhase(undefined), 5000); };
    sendEmergencyStop().then(() => done({ text: "Nothalt gesendet" }), (e: Error) => done({ text: `Nothalt nicht bestätigt! ${BY_HAND} ${e.message}`, warn: true }));
  };
  if (!available) return <div className="emergency-stop"><p className="estop-off" role="status"><strong>Nothalt hier nicht verfügbar</strong> An der Zentrale oder am Handregler anhalten.</p></div>;
  const shown = active && !phase?.warn ? { text: "Nothalt aktiv, von der Zentrale gemeldet" } : phase;
  return (
    <div className="emergency-stop">
      <p className={shown?.warn ? "stop-error" : "stop-note"} role={shown?.warn ? "alert" : "status"}>{shown?.text}</p>
      <button type="button" data-use="nothalt" className="estop" onClick={stop}>Nothalt</button>
    </div>
  );
}
