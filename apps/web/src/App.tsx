import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { LogoMark } from "./logo";
import { api, sendEmergencyStop, stationKey, useStation, type LocoNetLine, type SessionUser, type StationState } from "./api";
import { ProfilePage } from "./profile";
import { AdminView } from "./admin";
import { SignalsTab, ToStellwerkHint } from "./devices";
import { DriveTab, ModeSelect, useAutoLocoScan } from "./drive";
import { SplitTab } from "./split";
import { Login, useSession } from "./login";
import { AchievementBanner } from "./achievements";
import { DisplayView, LayoutTab } from "./layout";
import { CameraSidebar, CameraToggle, useCameraColumn, useCameras } from "./camera";
import { TimetableOperate } from "./timetable";
import { useRoute, type OperatePage, type Route } from "./route";
import { FullscreenButton, GlassButton, HeaderMenu, MacroBar, NightButton } from "./system";
import { ReportButton } from "./feedback";
import { PhoneButton } from "./phone";
import { UiIcon } from "./ui-icon";
import { useUsage } from "./usage";
import { ActionDialog } from "./action-dialog";
import { LoadFailed } from "./load-failed";

type Run = (p: Promise<unknown>) => Promise<void>;
const post = (url: string, body?: unknown) => api("POST", url, body);
const put = (url: string, body?: unknown) => api("PUT", url, body);

/** Erst beim Öffnen geladen. Scheitert das (WLAN weg, Server inzwischen aktualisiert), hilft nur Neuladen; der Rest der Seite bleibt bedienbar. */
const LightTab = lazy(() => import("./light").then((m) => ({ default: m.LightTab }), () => ({
  default: () => <LoadFailed what="Die Lichter" reason="Die Verbindung ist unterbrochen, oder der Server wurde aktualisiert." retry={() => window.location.reload()} />,
})));

/** Everyday operation. Everything else is in the administration (admin.tsx). */
const OPERATE: [OperatePage, string, string?][] = [
  ["drive", "Fahren"],
  ["layout", "Stellwerk"],
  ["split", "Fahren + Stellwerk", "Lok und Stellwerk nebeneinander bzw. zum Umschalten"],
  ["timetable", "Fahrplan"],
  ["turnouts", "Weichen", "Weichen nach Adresse schalten"],
  ["signals", "Signale", "Signale nach Adresse schalten"],
  ["light", "Licht", "Lichter der Häuser und Laternen schalten"],
];

/** Nutzungszählung: alles auf diesen Seiten ohne eigene Kennung (usage.ts) */
const PAGE_USE: Partial<Record<OperatePage, string>> = { timetable: "fahrplan", turnouts: "weichen", signals: "signale", light: "licht" };

/** A Z21 offers everything; a zLink decoder only its signals, a booster nothing to operate. „Licht“ braucht keine Zentrale. */
export function operatePages(state?: StationState): typeof OPERATE {
  const kind = state?.hw?.kind;
  if (!state?.connected || kind === "booster") return OPERATE.filter(([id]) => id === "light");
  if (kind === "decoder") return OPERATE.filter(([id]) => id === "signals" || id === "light");
  // Die Doppelansicht braucht ein Gleisbild
  return (state.layout?.tiles.length ?? 0) > 0 ? OPERATE : OPERATE.filter(([id]) => id !== "split");
}

function Main({ logout, user, refresh }: { logout?: () => void; user?: SessionUser; refresh: () => void }) {
  const { state, watchWire, wire, loconet, online, fresh, clearWire, clearLoconet } = useStation();
  const [route, go] = useRoute();
  const { cameras, reload: reloadCameras } = useCameras();
  const [error, setError] = useState<string>();
  const [stopError, setStopError] = useState<string>();
  const [version, setVersion] = useState<string>();
  useEffect(() => { if (online) api<{ version: string }>("GET", "/api/version").then((v) => setVersion(v.version), () => {}); }, [online]);
  const run: Run = async (p) => { try { setError(undefined); await p; } catch (e) { setError((e as Error).message); } };

  // Nach der Anmeldung einmal versuchen, die hinterlegte Zentrale wieder zu verbinden (eine Zentrale für alle Benutzer).
  const triedReconnect = useRef(false);
  const [reconnecting, setReconnecting] = useState(false);
  const reconnect = async (quiet = false) => {
    setReconnecting(true);
    try { setError(undefined); await post("/api/reconnect"); } catch (e) { if (!quiet) setError((e as Error).message); else setReconnectFailed((e as Error).message); } finally { setReconnecting(false); }
  };
  const [reconnectFailed, setReconnectFailed] = useState<string>();
  useEffect(() => {
    if (!fresh || !state || triedReconnect.current) return;
    triedReconnect.current = true;
    if (!state.connected && !state.demo && state.lastHost) void reconnect(true);
  }, [state, fresh]); // eslint-disable-line react-hooks/exhaustive-deps

  useUsage(!!state?.usage);
  const connected = !!state?.connected;
  const kind = state?.hw?.kind;
  const isAdmin = !user || user.role === "admin"; // without accounts (shared password) everybody administers
  const camAvailable = state?.demo === true || cameras.length > 0 || isAdmin;
  const cam = useCameraColumn(camAvailable);
  const admin = route.area === "admin" && isAdmin;
  const profile = route.area === "profile" && !!user;
  const page = route.area === "operate" ? route.page : undefined;
  const lastOperate = useRef<OperatePage>();
  useEffect(() => { if (route.area === "operate") lastOperate.current = route.page; }, [route]);
  useAutoLocoScan(state, fresh, isAdmin, run);
  const connection = !online ? "Server offline" : !fresh ? "Zustand wird geladen" : state?.demo ? "Demo" : connected ? "Verbunden" : "Zentrale getrennt";
  const station = !fresh ? undefined : state?.demo ? "Simulierte Zentrale" : connected ? [state?.hw?.hwName ?? "Z21", state?.host].filter(Boolean).join(" · ") : undefined;
  const profileLabel = user ? `Profil und Erfolge · ${user.displayName}${isAdmin ? " (Admin)" : ""}` : "";
  const canStop = !fresh || (connected && kind !== "decoder");
  const emergencyStop = canStop ? (
    <div className="emergency-stop">
      {stopError && <p className="stop-error" role="alert">{stopError}</p>}
      <button type="button" data-use="nothalt" className="estop" onClick={() => {
        setStopError(undefined);
        void sendEmergencyStop().catch((reason: Error) => setStopError(`Nothalt nicht bestätigt! Im Zweifel an der Zentrale oder am Handregler anhalten. ${reason.message}`));
      }}>Nothalt</button>
    </div>
  ) : undefined;

  return (
    <div className={`shell${admin ? " wide" : ""}${cam.shown ? "" : " nocam"}`}>
      <AchievementBanner view={state?.achievements} />
      <div className="app">
        <header className="app-header">
          <div className="header-row">
            <div className="header-identity">
              <div className="header-brand">
                <LogoMark />
                <h1>OpenStellwerk</h1>
                {version && <small className="version" title="Installierte Version">v{version}</small>}
              </div>
              <span className="connection-status" role="status" title={station}>
                <span className={`dot ${fresh && connected ? "ok" : online ? "warn" : "bad"}`} aria-hidden="true" />
                <span className="connection-text">{connection}</span>
                {station && !state?.demo && <span className="connection-detail">· {station}</span>}
              </span>
            </div>
            <nav className="areas" aria-label="Hauptbereiche">
              <button type="button" data-use="bereich-bedienen" className={!admin && !profile ? "active" : ""} aria-current={!admin && !profile ? "page" : undefined}
                onClick={() => go({ area: "operate", page: lastOperate.current })} title="Bedienen"><UiIcon name="operate" /><span>Bedienen</span></button>
              {isAdmin && (
                <button type="button" data-use="bereich-verwaltung" className={admin ? "active" : ""} aria-current={admin ? "page" : undefined}
                  onClick={() => go({ area: "admin" })} title="Verwaltung"><UiIcon name="settings" /><span>Verwaltung</span></button>
              )}
            </nav>
            {isAdmin && state?.update?.available && (
              <button type="button" className="update-badge" onClick={() => go({ area: "admin", page: "update" })} title="Zur Update-Seite">Update v{state.update.latest}</button>
            )}
            {connected && kind !== "decoder" && state && <PowerBar state={state} fresh={fresh} run={run} />}
            <HeaderMenu>{(close) => <>
              {!admin && !profile && camAvailable && <CameraToggle on={cam.on} toggle={cam.toggle} />}
              <NightButton />
              <GlassButton />
              <FullscreenButton />
              <PhoneButton emergencyStop={emergencyStop} />
              <ReportButton by={user?.displayName} emergencyStop={emergencyStop} />
              {user && (
                <button type="button" className={`icon-button${profile ? " active" : ""}`} onClick={() => { close(); go({ area: "profile" }); }}
                  aria-current={profile ? "page" : undefined} title={profileLabel}><UiIcon name="profile" /><span>{user.displayName}: Profil und Erfolge</span></button>
              )}
              {logout && <button type="button" className="icon-button" onClick={() => { close(); logout(); }}><UiIcon name="logout" /><span>Abmelden</span></button>}
              {version && <small className="version">Version {version}</small>}
            </>}</HeaderMenu>
          </div>
        </header>
        {!fresh && state && <p className="stale-state" role="status">
          {online ? "Zustandsabgleich läuft. Die angezeigten Daten sind noch veraltet."
            : "Verbindung unterbrochen. Die angezeigten Daten sind veraltet und Fahr- und Schaltbefehle gesperrt."}
        </p>}
        {error && <div className="error app-error" role="alert"><span>{error}</span><button type="button" className="icon-button" aria-label="Meldung schließen" onClick={() => setError(undefined)}><UiIcon name="close" /></button></div>}
        {state?.unsavedFiles?.length ? <p className="hint warn" role="alert">Der Server kann gerade nicht speichern ({state.unsavedFiles.join(", ")}). Ist die SD-Karte voll oder schreibgeschützt? Änderungen gehen sonst beim Neustart verloren.</p> : null}
        {profile && user ? (
          <fieldset className="command-surface" disabled={!fresh}><ProfilePage user={user} state={state} run={run} done={refresh} /></fieldset>
        ) : admin ? (
          <AdminView
            me={user} state={state} wire={wire} watchWire={watchWire} loconet={loconet as LocoNetLine[]} clearWire={clearWire} clearLoconet={clearLoconet}
            cameras={cameras} reloadCameras={reloadCameras} run={run} page={route.area === "admin" ? route.page : undefined} go={go} fresh={fresh}
          />
        ) : (
          <Operate state={state} online={online} fresh={fresh} page={page} run={run} go={go} canAdmin={isAdmin} reconnect={{ busy: reconnecting, failed: reconnectFailed, retry: () => { setReconnectFailed(undefined); void reconnect(true); } }} />
        )}
      </div>
      {!admin && !profile && cam.shown && <CameraSidebar cameras={cameras} demo={state?.demo} onConfigure={() => go({ area: "admin", page: "cameras" })} />}
      {emergencyStop && <div className="estop-dock">{emergencyStop}</div>}
      <ActionDialog available={fresh} connection={stationKey(state)} emergencyStop={emergencyStop} />
    </div>
  );
}

type Reconnect = { busy: boolean; failed?: string; retry: () => void };

function Operate({ state, online, fresh, page, run, go, canAdmin, reconnect }: { state?: StationState; online: boolean; fresh: boolean; page?: OperatePage; run: Run; go: (r: Route) => void; canAdmin: boolean; reconnect: Reconnect }) {
  const pages = operatePages(state);
  const onlyLight = pages.length === 1;
  // Ohne Zentrale steht zuerst da, was fehlt; „Licht“ nur, wenn es ausdrücklich gewählt ist
  const current = pages.find(([id]) => id === page)?.[0] ?? (onlyLight ? undefined : pages[0]![0]);
  const notReady = <NotReady state={state} online={online && fresh} run={run} go={go} reconnect={reconnect} canAdmin={canAdmin} />;
  if (!state) return notReady;
  const setTab = (next: OperatePage) => go({ area: "operate", page: next });
  /** Sprung in die Verwaltung; nur für Admins, sonst bleibt der Hinweis reiner Text. */
  const toAdmin = canAdmin ? (page: string) => go({ area: "admin", page }) : undefined;
  const toStellwerk = (state.layout?.tiles.length ?? 0) > 0 ? () => setTab("layout") : undefined;
  return (
    <>
      <nav className="operatenav" aria-label="Anlagenbedienung">
        {pages.map(([id, label, title]) => (
          <button key={id} type="button" data-use={`seite-${id}`} className={current === id ? "active" : ""} aria-current={current === id ? "page" : undefined}
            title={title} onClick={() => setTab(id)}><UiIcon name={id} />{label}</button>
        ))}
      </nav>
      {!current ? notReady : <main>
        <fieldset className="command-surface" disabled={!fresh} aria-label="Anlagensteuerung" data-use={PAGE_USE[current]}>
          {!onlyLight && <MacroBar state={state} run={run} />}
          {!state.connected && <p className="hint">Keine Zentrale verbunden, das Licht geht trotzdem. <button type="button" className="linkish" onClick={() => go({ area: "operate" })}>Zentrale verbinden</button></p>}
          {current === "drive" && <DriveTab state={state} run={run} toAdmin={toAdmin} fresh={fresh} />}
          {current === "split" && <SplitTab state={state} run={run} toAdmin={toAdmin} fresh={fresh} />}
          {current === "layout" && <LayoutTab state={state} run={run} toAdmin={toAdmin} fresh={fresh} />}
          {current === "timetable" && <TimetableOperate state={state} run={run} toAdmin={toAdmin} />}
          {current === "turnouts" && <TurnoutsTab state={state} run={run} toStellwerk={toStellwerk} />}
          {current === "signals" && <SignalsTab state={state} run={run} toStellwerk={toStellwerk} />}
          {current === "light" && <Suspense fallback={<div className="panel"><p className="hint" role="status">Licht wird geladen …</p></div>}><LightTab state={state} run={run} toAdmin={toAdmin} /></Suspense>}
        </fieldset>
      </main>}
    </>
  );
}

/** Nothing to operate yet: say why and offer the way forward instead of showing empty tabs. */
function NotReady({ state, online, run, go, reconnect, canAdmin }: { state?: StationState; online: boolean; run: Run; go: (r: Route) => void; reconnect: Reconnect; canAdmin: boolean }) {
  if (!online) return <div className="panel notready"><h2>Server nicht erreichbar</h2><p className="hint">Die Verbindung zum Server ist unterbrochen. Die Seite verbindet sich von selbst wieder.</p></div>;
  if (state?.connected) {
    return (
      <div className="panel notready">
        <h2>Dieses Gerät hat keine Bedienung</h2>
        <p className="hint">Einstellungen und Status findest du in der Verwaltung.</p>
        <div className="row"><button className="active" onClick={() => go({ area: "admin", page: "device" })}>Zur Verwaltung</button></div>
      </div>
    );
  }
  if (state?.lastHost && !state.demo) {
    return (
      <div className="panel notready">
        <h2>{reconnect.busy ? "Verbinde mit der Zentrale …" : "Nicht mit der Zentrale verbunden"}</h2>
        <p className="hint">Hinterlegte Zentrale: {state.lastHost}{state.lastPort ? `:${state.lastPort}` : ""}.{" "}
          {reconnect.busy ? "Das dauert wenige Sekunden." : reconnect.failed ?? "Ist sie eingeschaltet, kannst du es erneut versuchen."}</p>
        <div className="row">
          <button className="active" disabled={reconnect.busy} onClick={reconnect.retry}>Erneut verbinden</button>
          {canAdmin && <button onClick={() => go({ area: "admin", page: "station" })}>Andere Zentrale …</button>}
          {canAdmin && <button onClick={() => run(post("/api/demo", { on: true }))}>Demo starten</button>}
        </div>
      </div>
    );
  }
  return (
    <div className="panel notready">
      <h2>Nicht mit einer Zentrale verbunden</h2>
      <p className="hint">{canAdmin ? "Verbinde dich mit deiner Z21, oder probiere alles ohne Hardware im Demo-Modus aus." : "Es ist noch keine Zentrale hinterlegt. Das richtet ein Administrator in der Verwaltung ein."}</p>
      <div className="row">
        {canAdmin && <button className="active" onClick={() => go({ area: "admin", page: "station" })}>Mit Zentrale verbinden</button>}
        {canAdmin && <button onClick={() => run(post("/api/demo", { on: true }))}>Demo starten</button>}
      </div>
    </div>
  );
}

/** Read-only second screen, opened as /#/anzeige. */
function Display() {
  const { state, fresh } = useStation();
  return <DisplayView state={state} fresh={fresh} />;
}

/** Shows the login form when the server asks for a password, the application otherwise. */
export function App() {
  const session = useSession();
  const [route] = useRoute();
  if (!session.known) return session.offline ? <div className="app"><div className="panel notready" role="status"><h2>Server nicht erreichbar</h2><p className="hint">Es wird alle paar Sekunden neu versucht. Prüfe, ob der Server läuft und dieses Gerät im selben Netz ist.</p></div></div> : null;
  if (!session.authenticated) return <Login onDone={session.refresh} usersMode={session.usersMode} />;
  if (route.area === "display") return <Display />;
  return <Main logout={session.required ? session.logout : undefined} user={session.user} refresh={session.refresh} />;
}

const POWER: Record<string, string> = { on: "Gleisspannung an", off: "Gleisspannung aus", shortCircuit: "Kurzschluss", programming: "Programmiergleis", emergencyStop: "Nothalt" };

function PowerBar({ state, fresh, run }: { state: StationState; fresh: boolean; run: Run }) {
  const on = state.power === "on";
  // „Ausschalten“ wird im Schreck gern doppelt gedrückt: dieselbe Taste darf dann nicht sofort wieder einschalten.
  const [guard, setGuard] = useState(false);
  const wasOn = useRef(on);
  useEffect(() => {
    if (wasOn.current && !on) setGuard(true);
    wasOn.current = on;
  }, [on]);
  useEffect(() => {
    if (!guard) return;
    const h = setTimeout(() => setGuard(false), 1500);
    return () => clearTimeout(h);
  }, [guard]);
  const locked = !on && (guard || wasOn.current); // wasOn: the very first render after the change, before the effect ran
  return (
    <div className="power">
      <span className={`pill ${fresh ? state.power ?? "" : "warn"}`}>{fresh ? POWER[state.power ?? ""] ?? "Zustand unbekannt" : "Gleisspannung unbekannt"}</span>
      <button type="button" data-use="gleisspannung" disabled={!fresh || locked} title={on ? "Gleisspannung ausschalten" : "Gleisspannung einschalten"} onClick={() => run(post("/api/power", { on: !on }))}><UiIcon name="power" /><span>{on ? "Ausschalten" : "Einschalten"}</span></button>
    </div>
  );
}

/** Weichenstand, wie die Zentrale ihn meldet, auf Deutsch. */
const TURNOUT_POS: Record<string, string> = { unknown: "unbekannt", p0: "Ausgang 1", p1: "Ausgang 2", invalid: "ungültig" };

function TurnoutsTab({ state, run, toStellwerk }: { state: StationState; run: Run; toStellwerk?: () => void }) {
  const [addr, setAddr] = useState(1);
  return (
    <section>
      <ToStellwerkHint go={toStellwerk} />
      <div className="panel">
        <h2>Weiche schalten</h2>
        <div className="row tight">
          <label>Weichenadresse <input type="number" min={1} value={addr} onChange={(e) => setAddr(Number(e.target.value))} /></label>
          <span className="pill">Stand: {TURNOUT_POS[state.turnouts[addr] ?? ""] ?? "–"}</span>
        </div>
        <div className="row" role="group" aria-label="Ausgang schalten">
          <button type="button" onClick={() => run(post(`/api/turnout/${addr}`, { output: 0 }))}>Ausgang 1 (0)</button>
          <button type="button" onClick={() => run(post(`/api/turnout/${addr}`, { output: 1 }))}>Ausgang 2 (1)</button>
        </div>
        <p className="hint">Welcher Ausgang „gerade“ oder „abzweigend“ ist, hängt von der Verdrahtung ab.</p>
        <h3>Decoderformat</h3>
        <div className="row tight">
          <label>Format <ModeSelect value={addr >= 257 ? "dcc" : state.modes.turnout[addr]} onChange={(m) => run(put(`/api/turnout/${addr}/mode`, { mode: m }))} /></label>
          <button type="button" className="labeled-icon" onClick={() => run(api("GET", `/api/turnout/${addr}/mode`))}><UiIcon name="read" />Format lesen</button>
        </div>
        <p className="hint">Adressen ab 257 sind immer DCC.</p>
      </div>
    </section>
  );
}
