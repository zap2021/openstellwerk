import { Component, type ReactNode } from "react";
import { sendEmergencyStop } from "./api";

/** Fängt einen Fehler in der Anzeige ab: ohne das bliebe die Seite leer, auch der Nothalt wäre weg. */
export class CrashGuard extends Component<{ children: ReactNode }, { error?: Error; stop?: string }> {
  state: { error?: Error; stop?: string } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    const { error, stop } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="app">
        <div className="panel notready" role="alert">
          <h2>Die Anzeige ist abgestürzt</h2>
          <p className="hint">Züge fahren unter Umständen weiter. Halte im Zweifel alles an und lade die Seite neu.</p>
          <div className="row"><button type="button" className="active" onClick={() => window.location.reload()}>Seite neu laden</button></div>
          <p className="hint">Technische Meldung: {error.message}</p>
        </div>
        <div className="estop-dock"><div className="emergency-stop">
          {stop && <p className="stop-error" role="alert">{stop}</p>}
          <button type="button" className="estop" onClick={() => { sendEmergencyStop().then(() => this.setState({ stop: "Nothalt ausgelöst." }), (e: Error) => this.setState({ stop: `Nothalt nicht bestätigt! ${e.message}` })); }}>Nothalt</button>
        </div></div>
      </div>
    );
  }
}
