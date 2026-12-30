import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { imageUrl } from "./loco-image";
import { LocoPicture } from "./loco-picture";
import { kmh } from "./calibration";
import { api, stationKey, type GarageLoco, type StationState } from "./api";
import { Automations } from "./automations";
import { sure } from "./confirm";
import { LOCO_PRESETS, findPreset } from "./loco-presets";
import { Trailing } from "./command";
import { mayLeave } from "./unsaved";
import { FN_ICON_IDS, FnIcon, fnIconFor, fnIconLabel, type FnIconId } from "./fn-icons";
import { CvValues } from "./cv-values";
import { SmoothSlider } from "./smooth-slider";
import { UiIcon } from "./ui-icon";

type Run = (p: Promise<unknown>) => Promise<void>;
const post = (url: string, body?: unknown) => api("POST", url, body);
const put = (url: string, body?: unknown) => api("PUT", url, body);

export function ModeSelect({ value, onChange }: { value?: string; onChange: (m: "dcc" | "mm") => void }) {
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value as "dcc" | "mm")}>
      <option value="" disabled>–</option>
      <option value="dcc">DCC</option>
      <option value="mm">Motorola</option>
    </select>
  );
}

const SCAN_DEFAULT = { from: 1, to: 50 };
const RAILCOM_FRESH_MS = 60_000;

/** Same rule as on the server: a queried address always answers, only a non-idle state means "in use". */
const isActive = (l: StationState["locos"][number]) => l.busy || l.speed > 0 || l.emergencyStop || l.functions.some(Boolean);

const DEFAULT_FN_NAMES: Record<number, string> = { 0: "Licht" };

interface Candidate {
  address: number;
  name?: string;
  saved: boolean;
  onTrack: boolean;
  busy: boolean;
  active: boolean;
  via: string[];
  imageVersion?: number;
}

/** Everything we have learned about which loco addresses are in use, from all sources, one row per address. */
function useCandidates(state: StationState): Candidate[] {
  return useMemo(() => {
    const map = new Map<number, Candidate>();
    const get = (address: number) => {
      let c = map.get(address);
      if (!c) map.set(address, (c = { address, saved: false, onTrack: false, busy: false, active: false, via: [] }));
      return c;
    };
    const via = (c: Candidate, v: string) => { if (!c.via.includes(v)) c.via.push(v); };
    for (const g of state.garage ?? []) {
      const c = get(g.address);
      c.saved = true;
      c.name = g.name;
      c.imageVersion = g.imageVersion;
    }
    const own = new Set(state.ownLocos ?? []);
    for (const l of state.locos) {
      if (!isActive(l)) continue;
      const c = get(l.address);
      c.active = true;
      c.busy = l.busy && !own.has(l.address); // „busy“ nach eigenem Befehl kommt von uns, nicht von einem anderen Regler
      via(c, "Zentrale");
    }
    const now = Date.now();
    for (const r of state.railcom) {
      if (r.address < 1 || now - r.ts > RAILCOM_FRESH_MS) continue;
      const c = get(r.address);
      c.onTrack = true;
      via(c, "RailCom");
    }
    for (const d of state.loconetDetectors) if (d.locoAddress && d.occupied !== false) { const c = get(d.locoAddress); c.onTrack = true; via(c, "Melder"); }
    for (const d of state.canDetectors) for (const p of d.ports) for (const l of p.locos) if (l.address > 0) { const c = get(l.address); c.onTrack = true; via(c, "Melder"); }
    return [...map.values()].sort((a, b) => a.address - b.address);
  }, [state.garage, state.locos, state.ownLocos, state.railcom, state.loconetDetectors, state.canDetectors]);
}

function status(c: Candidate) {
  if (c.onTrack) return { text: "auf dem Gleis erkannt", cls: "ok" };
  if (c.busy) return { text: "belegt (anderer Regler)", cls: "warn" };
  if (c.active) return { text: "in der Zentrale aktiv", cls: "ok" };
  return { text: "gespeichert, aktuell nicht gemeldet", cls: "" };
}

/** Whether the function area shows only labelled functions; kept per browser. */
const onlyNamedStored = () => { try { return localStorage.getItem("openstellwerk.fnOnlyNamed") !== "0"; } catch { return true; } };
const storeOnlyNamed = (on: boolean) => { try { localStorage.setItem("openstellwerk.fnOnlyNamed", on ? "1" : "0"); } catch { /* private mode */ } };

const remembered = () => { try { return Number(localStorage.getItem("openstellwerk.loco")) || 0; } catch { return 0; } };
const remember = (a: number) => { try { localStorage.setItem("openstellwerk.loco", String(a)); } catch { /* private mode */ } };

/** Verwaltung → Anlage → Loks suchen: belegte Adressen suchen, Lok am Programmiergleis lesen, RailCom-Erkennung. */
export function LocoSearch({ state, run }: { state: StationState; run: Run }) {
  const [range, setRange] = useState(SCAN_DEFAULT);
  const scan = state.scan;
  const progress = scan ? Math.round(((scan.current - scan.from + (scan.running ? 0 : 1)) / (scan.to - scan.from + 1)) * 100) : 0;
  return (
    <div className="panel locosearch">
      <p className="hint">Gefundene Loks erscheinen unter Bedienen → Fahren. Beim Verbinden sucht OpenStellwerk die üblichen Adressen (1 bis 50) von selbst.</p>
      <div className="row tight">
        <label>Adressen <input type="number" min={1} max={9999} value={range.from} onChange={(e) => setRange({ ...range, from: Number(e.target.value) })} /></label>
        <label>bis <input type="number" min={1} max={9999} value={range.to} onChange={(e) => setRange({ ...range, to: Number(e.target.value) })} /></label>
      </div>
      <div className="row tight">
        {scan?.running
          ? <button onClick={() => run(api("DELETE", "/api/garage/scan"))}>Suche abbrechen</button>
          : <button onClick={() => run(post("/api/railcom/poll", { addr: 0 }).then(() => post("/api/garage/scan", range)))}>Belegte Adressen suchen</button>}
        <button
          title="Eine Lok auf das Programmiergleis stellen und ihre Adresse aus den CVs lesen"
          onClick={async () => await sure("Lok auf dem Programmiergleis auslesen (CV29, CV1 bzw. CV17/18)? Das kann einige Sekunden dauern.") && run(post("/api/garage/read-prog"))}
        >Programmiergleis lesen</button>
      </div>
      {scan && (
        <div className="scan">
          <progress max={100} value={scan.running ? progress : 100} />
          <small>
            {scan.running ? `Suche ${scan.current}/${scan.to} …` : scan.error ? scan.error : `Suche beendet (${scan.from}–${scan.to})`}
            {" "}– {scan.found.length} gefunden
          </small>
        </div>
      )}
      <label className="check">
        <input type="checkbox" checked={state.monitors.railcom} onChange={(e) => run(put("/api/monitors", { railcom: e.target.checked }))} />
        RailCom-Erkennung (dauerhaft)
      </label>
      <details>
        <summary>Wie funktioniert die Lok-Erkennung?</summary>
        <p className="hint">Gefunden wird, was die Zentrale kennt (Handregler, Apps, Lichter an) und was per RailCom oder Melder auf dem Gleis gemeldet wird. Eine stehende, unbenutzte Lok ohne RailCom lässt sich nicht erkennen – dann Adresse unten eintragen oder vom Programmiergleis lesen.</p>
      </details>
    </div>
  );
}

/** Diese Suche gehört zur Verbindung, nicht zur Lebensdauer eines Fahrpults. */
export function useAutoLocoScan(state: StationState | undefined, fresh: boolean, enabled: boolean, run: Run) {
  const scanned = useRef<string>();
  const current = useRef<string>();
  const sessionKey = state?.hw?.kind === "z21" ? stationKey(state) : undefined;
  const hasScan = state?.scan !== undefined;
  useLayoutEffect(() => {
    current.current = fresh && enabled ? sessionKey : undefined;
    return () => { current.current = undefined; };
  }, [fresh, enabled, sessionKey]);
  useEffect(() => {
    if (!fresh) return;
    if (!sessionKey) { scanned.current = undefined; return; }
    if (!enabled || scanned.current === sessionKey) return;
    scanned.current = sessionKey;
    // Die Zentrale hält auch das Ergebnis der letzten Suche bis zur nächsten Verbindung.
    if (hasScan) return;
    void run(post("/api/railcom/poll", { addr: 0 }).then(() => {
      if (current.current === sessionKey) return post("/api/garage/scan", SCAN_DEFAULT);
      if (scanned.current === sessionKey) scanned.current = undefined;
    }).catch((error: Error & { status?: number }) => {
      // Ein anderer Browser kann zwischen Zustandsmeldung und Anfrage eine Suche starten.
      if (error.status !== 409) throw error;
    }));
    // Der Aufruf wird über den Verbindungszustand ausgelöst.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, hasScan, enabled, fresh]);
}

/**
 * `strip` ersetzt die Lokliste durch eine waagerechte Leiste (Ansicht „Fahren + Stellwerk“): "inline" über dem Fahrpult,
 * ein Element = dorthin, damit sie über Fahrpult und Gleisbild reicht.
 */
export function DriveTab({ state, run, toAdmin, fresh, strip }: { state: StationState; run: Run; toAdmin?: (page: string) => void; fresh: boolean; strip?: "inline" | HTMLElement }) {
  const candidates = useCandidates(state);
  const [selected, setSelected] = useState<number>(remembered);
  const [manual, setManual] = useState("");
  /** What the right-hand side shows for the selected loco: the throttle with its functions, the loco's automations, or its settings. */
  const [view, setView] = useState<"drive" | "automation" | "settings">("drive");
  const controlsRef = useRef<HTMLDivElement>(null);
  const scan = state.scan;

  // Preselect something useful.
  useEffect(() => {
    if (selected && candidates.some((c) => c.address === selected)) return;
    const first = candidates.find((c) => c.onTrack) ?? candidates.find((c) => c.saved) ?? candidates[0];
    if (first && !selected) setSelected(first.address);
  }, [candidates, selected]);

  /** Auf dem Handy: nach dem Antippen einer Lok zum Fahrpult springen. */
  const narrow = useNarrow();
  const canAdmin = !!toAdmin; // the server refuses the rest to the role "user"
  const leave = async (next: () => void) => { if (await mayLeave()) next(); };
  const select = (a: number) => {
    setSelected(a); remember(a);
    if (narrow && !strip) requestAnimationFrame(() => controlsRef.current?.scrollIntoView({ block: "start" }));
  };

  const add = (
    <form
      className="row tight"
      onSubmit={(e) => {
        e.preventDefault();
        const a = Number(manual);
        if (!Number.isInteger(a) || a < 1 || a > 9999) return;
        // Only admins keep a list of locos; everybody may drive any address.
        void leave(() => { if (canAdmin) void run(post("/api/garage", { address: a }).then(() => { select(a); setManual(""); })); else { select(a); setManual(""); } });
      }}
    >
      <input type="number" min={1} max={9999} aria-label="Lokadresse" placeholder="Adresse" value={manual} onChange={(e) => setManual(e.target.value)} />
      <button type="submit" data-use="lok-adresse" className="icon-button" aria-label={canAdmin ? "Lok hinzufügen" : "Lok wählen"} title={canAdmin ? "Lok hinzufügen" : "Lok wählen"}><UiIcon name="add" /></button>
    </form>
  );
  const locos = (
    <aside className="panel locos">
      <h2>Loks</h2>
      {scan?.running && <div className="scan">
        <span className="hint">Loks werden gesucht · Adresse {scan.current} von {scan.to}</span>
        <progress aria-label="Fortschritt der Loksuche" max={scan.to - scan.from + 1} value={scan.current - scan.from} />
      </div>}

      <ul className="loco-list">
        {candidates.length === 0 && (
          <li className="empty">
            Noch keine Lok erkannt.{" "}
            {toAdmin ? <button type="button" className="linkish" onClick={() => toAdmin("locos")}>Loks suchen</button> : "Trage unten eine Adresse ein."}
          </li>
        )}
        {candidates.map((c) => {
          const st = status(c);
          const live = state.locos.find((l) => l.address === c.address);
          return (
            <li key={c.address}>
              <button data-use="lok-wahl" data-use-id={c.address} className={`loco-item ${selected === c.address ? "active" : ""}`} aria-pressed={selected === c.address} onClick={() => void leave(() => select(c.address))}>
                {c.imageVersion ? <img className="thumb" src={imageUrl(c.address, c.imageVersion)} alt="" loading="lazy" /> : null}
                <span className="addr">{c.address}</span>
                <span className="meta">
                  <strong>{c.name || `Lok ${c.address}`}</strong>
                  <small className={st.cls}>{st.text}</small>
                </span>
                {live && live.speed > 0 && <span className="speed">{live.forward ? "▶" : "◀"} {live.speed}</span>}
              </button>
              {canAdmin && c.saved && (
                <button type="button" data-use="lok-entfernen" className="icon-button" aria-label={`Lok ${c.address} aus der Liste entfernen`} title="Aus der Liste entfernen"
                  onClick={async () => await sure(`„${c.name || `Lok ${c.address}`}“ (Adresse ${c.address}) aus der Liste entfernen? Name, Bild und Einstellungen dieser Lok werden gelöscht.${live && live.speed > 0 ? " Sie fährt gerade und wird dadurch nicht angehalten." : ""}`) && run(api("DELETE", `/api/garage/${c.address}`))}><UiIcon name="close" /></button>
              )}
            </li>
          );
        })}
      </ul>
      {add}
    </aside>
  );
  const controls = selected ? (
    <div className="controls" ref={controlsRef}>
      <nav className="subnav loco-nav" aria-label="Ansicht der Lok">
        <button data-use="lok-fahren" className={view === "drive" ? "active" : ""} aria-current={view === "drive" ? "page" : undefined} onClick={() => void leave(() => setView("drive"))}>Fahren</button>
        {canAdmin && <button data-use="lok-automatik" className={view === "automation" ? "active" : ""} aria-current={view === "automation" ? "page" : undefined} onClick={() => setView("automation")}>Automatik</button>}
        <button data-use="lok-einstellungen" className={view === "settings" ? "active" : ""} aria-current={view === "settings" ? "page" : undefined} onClick={() => void leave(() => setView("settings"))}>{canAdmin ? "Einstellungen" : "Bild"}</button>
      </nav>
      {view === "drive" ? (
        <>
          <Throttle key={selected} addr={selected} state={state} run={run} fresh={fresh} garage={state.garage?.find((g) => g.address === selected)} />
          <Functions key={`f${selected}`} addr={selected} state={state} run={run} garage={state.garage?.find((g) => g.address === selected)} />
        </>
      ) : view === "settings" ? (
        <LocoSettings key={`s${selected}`} addr={selected} state={state} run={run} canAdmin={canAdmin} garage={state.garage?.find((g) => g.address === selected)} />
      ) : (
        <Automations key={`a${selected}`} addr={selected} names={{ ...DEFAULT_FN_NAMES, ...(state.garage?.find((g) => g.address === selected)?.functionNames ?? {}) }} run={run} />
      )}
    </div>
  ) : (
    <div className="panel"><p>Wähle eine Lok aus der Liste oder trage eine Adresse ein.</p></div>
  );
  if (strip) {
    const bar = <LocoStrip candidates={candidates} state={state} selected={selected} onSelect={(a) => void leave(() => select(a))} toAdmin={toAdmin}>{add}</LocoStrip>;
    return <section className="drive">{strip === "inline" ? bar : createPortal(bar, strip)}{controls}</section>;
  }
  return <section className="drive">{locos}{controls}</section>;
}

/** Die Loks als eine Zeile: Bild, Adresse, Name, Zustandspunkt und Fahrstufe. Entfernen geht nur in der großen Liste. */
function LocoStrip({ candidates, state, selected, onSelect, toAdmin, children }: { candidates: Candidate[]; state: StationState; selected: number; onSelect: (a: number) => void; toAdmin?: (page: string) => void; children: React.ReactNode }) {
  const list = useRef<HTMLUListElement>(null);
  // Nur die Leiste rollen, nie die Seite.
  useEffect(() => {
    const ul = list.current, on = ul?.querySelector<HTMLElement>(".active");
    if (!ul || !on) return;
    const a = ul.getBoundingClientRect(), b = on.getBoundingClientRect();
    if (b.left < a.left) ul.scrollLeft -= a.left - b.left; else if (b.right > a.right) ul.scrollLeft += b.right - a.right;
  }, [selected, candidates.length]);
  return (
    <aside className="panel loco-strip" aria-label="Loks">
      <ul ref={list}>
        {candidates.length === 0 && (
          <li className="hint">{state.scan?.running ? "Loks werden gesucht …" : "Noch keine Lok erkannt."}{" "}
            {toAdmin && !state.scan?.running && <button type="button" className="linkish" onClick={() => toAdmin("locos")}>Loks suchen</button>}</li>
        )}
        {candidates.map((c) => {
          const st = status(c);
          const live = state.locos.find((l) => l.address === c.address);
          return (
            <li key={c.address}>
              <button data-use="lok-wahl" data-use-id={c.address} className={`loco-item ${selected === c.address ? "active" : ""}`} aria-pressed={selected === c.address} title={`${c.name || "Lok"} (Adresse ${c.address}): ${st.text}`} onClick={() => onSelect(c.address)}>
                {c.imageVersion ? <img className="thumb" src={imageUrl(c.address, c.imageVersion)} alt="" loading="lazy" /> : <span className="thumb none"><UiIcon name="drive" /></span>}
                <span className="addr">{c.address}</span>
                {c.name && <span className="name">{c.name}</span>}
                <i className={`dot ${st.cls}`} role="img" aria-label={st.text} />
                {live && live.speed > 0 && <span className="speed">{live.forward ? "▶" : "◀"} {live.speed}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {children}
    </aside>
  );
}

/** Schmaler Bildschirm (Handy, kleines Tablet hochkant)? */
export function useNarrow(query = "(max-width: 800px)"): boolean {
  const [narrow, setNarrow] = useState(() => (typeof window !== "undefined" && window.matchMedia?.(query).matches) || false);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return narrow;
}

function Throttle({ addr, state, run, garage, fresh }: { addr: number; state: StationState; run: Run; garage?: GarageLoco; fresh: boolean }) {
  const loco = state.locos.find((l) => l.address === addr);
  const [local, setLocal] = useState<number>();
  const target = state.ramps?.[addr];
  const actual = loco?.speed ?? 0;
  /** Was der Server weiß; die Schritt-Tasten rechnen damit, nie mit einem Reglerwert, der vielleicht nicht mehr gilt. */
  const known = target ?? actual;
  const speed = local ?? known;
  const forward = loco?.forward ?? true;
  const cal = state.calibration?.tables[String(addr)];

  // Subscribe to the loco's state once so that sliders and function buttons show the truth.
  useEffect(() => { if (fresh && !loco) void api("GET", `/api/loco/${addr}`).catch(() => undefined); }, [addr, fresh]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!fresh) { slider.current?.cancel(); setLocal(undefined); } }, [fresh]);

  const drive = (sp: number, fw: boolean) => run(post(`/api/loco/${addr}/drive`, { speed: Math.max(0, Math.min(126, sp)), forward: fw }));
  // Der Regler sendet laufend, höchstens alle 100 ms, und den letzten Wert immer: auch wenn der Finger danach liegen bleibt.
  const driveNow = useRef(drive);
  driveNow.current = drive;
  const slider = useRef<Trailing<{ sp: number; fw: boolean }>>(undefined);
  slider.current ??= new Trailing(({ sp, fw }) => { void driveNow.current(sp, fw); });
  useEffect(() => () => slider.current?.flush(), []); // Ansicht gewechselt: der gezeigte Wert gilt
  /** Stopp bei noch gehaltenem Regler: dessen Wert darf danach nicht mehr gesendet werden. */
  const dropSlider = () => { slider.current!.cancel(); setLocal(undefined); };
  const slide = (sp: number) => {
    setLocal(sp);
    slider.current!.push({ sp, fw: forward });
  };
  const release = (event: React.SyntheticEvent<HTMLInputElement>) => {
    if (local === undefined) return;
    if (event.currentTarget.matches(":disabled")) slider.current!.cancel();
    else { slider.current!.push({ sp: local, fw: forward }); slider.current!.flush(); }
    setLocal(undefined);
  };

  return (
    <div className="panel">
      <div className="throttle-heading">
        {garage?.imageVersion ? <img className="loco-hero" src={imageUrl(addr, garage.imageVersion)} alt="" /> : null}
        <div className="head">
          <h2>{garage?.name || `Lok ${addr}`}{garage?.name ? <small>Lok {addr}</small> : null}</h2>
        </div>
      </div>
      <div className="speedo">
        <strong className="big">{actual}</strong>
        <span className="dir">{actual === 0 ? "steht" : forward ? "vorwärts" : "rückwärts"}{actual > 0 && cal ? `, ≈ ${kmh(cal, actual)} km/h` : ""}</span>
        {target !== undefined && <span className="dir ramp-target"><i className="ramp-swatch" aria-hidden="true" />Ziel {target}</span>}
      </div>
      <SmoothSlider use="regler" dragOnly label="Fahrstufe" min={0} max={126} value={speed} actual={actual} onSlide={slide} onRelease={release} />
      <div className="row throttle-actions">
        <div className="throttle-keys" role="group" aria-label="Fahrstufe ändern" data-use="stufen">
          <button aria-label="Fahrstufe um 10 senken" onClick={() => drive(known - 10, forward)}>−10</button>
          <button aria-label="Fahrstufe um 1 senken" onClick={() => drive(known - 1, forward)}>−1</button>
          <button aria-label="Fahrstufe um 1 erhöhen" onClick={() => drive(known + 1, forward)}>+1</button>
          <button aria-label="Fahrstufe um 10 erhöhen" onClick={() => drive(known + 10, forward)}>+10</button>
        </div>
        {/* Richtungswechsel mit der Ist-Geschwindigkeit, damit die Lok nicht auf die Zielstufe springt. */}
        <div className="throttle-keys" role="group" aria-label="Fahrtrichtung">
          <button data-use="richtung" data-use-id="zurueck" className={`icon-button${!forward ? " active" : ""}`} aria-label="Rückwärts" aria-pressed={!forward} title="Rückwärts"
            onClick={() => drive(actual, false)}><UiIcon name="backward" /></button>
          <button data-use="richtung" data-use-id="vor" className={`icon-button${forward ? " active" : ""}`} aria-label="Vorwärts" aria-pressed={forward} title="Vorwärts"
            onClick={() => drive(actual, true)}><UiIcon name="forward" /></button>
        </div>
      </div>
      <div className="row">
        {/* Mit Trägheit bremst Stopp entlang der Rampe; läuft schon eine Bremsrampe auf 0, hält der zweite Druck sofort an. */}
        <button data-use="stopp" className="big-stop"
          title={target === 0 ? "Bremst schon auf Fahrstufe 0. Nochmal drücken: sofort anhalten" : "Lok anhalten (Fahrstufe 0). Mit eingestellter Beschleunigung bremst sie entlang der Rampe, doppelt so schnell wie normales Langsamerwerden. Nochmal drücken: sofort anhalten"}
          onClick={() => { dropSlider(); void (target === 0 ? run(post(`/api/loco/${addr}/stop`, { forward })) : drive(0, forward)); }}>Stopp</button>
        <button data-use="lok-nothalt" className="danger" onClick={() => { dropSlider(); void run(post(`/api/loco/${addr}/estop`)); }} title="DCC-Not-Halt nur für diese Lok (Firmware ab 1.43)">Lok-Nothalt</button>
      </div>
    </div>
  );
}

/** Settings of one loco: its name, the output format stored in the command station, and rarely needed commands. */
function LocoSettings({ addr, state, run, garage, canAdmin }: { addr: number; state: StationState; run: Run; garage?: GarageLoco; canAdmin: boolean }) {
  const [binary, setBinary] = useState(29);
  const [name, setName] = useState(garage?.name ?? "");
  const [onlyNamed, setOnlyNamed] = useState(onlyNamedStored);
  const [presetId, setPresetId] = useState("");
  const [showAllFns, setShowAllFns] = useState(false);
  useEffect(() => { setName(garage?.name ?? ""); }, [garage?.name]);
  const loco = state.locos.find((l) => l.address === addr);
  const maxFn = loco && loco.functions.length > 29 ? 31 : 28;
  const typedNames = useRef<Record<number, string>>({});
  useEffect(() => { typedNames.current = {}; }, [garage?.functionNames]);
  const saveFnName = (n: number, text: string) => {
    if ((garage?.functionNames?.[n] ?? "") === text) return;
    // typed quickly one after the other: the state with the previous name may not be back yet
    typedNames.current = { ...typedNames.current, [n]: text };
    void run(put(`/api/garage/${addr}`, { functionNames: { ...(garage?.functionNames ?? {}), ...typedNames.current } }));
  };

  const saveFnIcon = (n: number, id: string | undefined) => {
    const next = { ...(garage?.functionIcons ?? {}) };
    if (id) next[n] = id; else delete next[n];
    void run(put(`/api/garage/${addr}`, { functionIcons: next }));
  };

  const preset = findPreset(presetId);
  const applyPreset = async () => {
    if (!preset) return;
    const has = Object.keys(garage?.functionNames ?? {}).length > 0;
    if (has && !await sure(`Die vorhandenen Funktionsnamen von Lok ${addr} durch die Vorlage „${preset.article} ${preset.name}“ ersetzen?`)) return;
    void run(put(`/api/garage/${addr}`, { functionNames: preset.functions, functionIcons: {}, ...(garage?.name ? {} : { name: preset.name }) }));
  };

  const fnNumbers = Array.from({ length: maxFn + 1 }, (_, n) => n);
  const beyondNamed = fnNumbers.some((n) => n > 12 && (garage?.functionNames?.[n] ?? DEFAULT_FN_NAMES[n]));
  const shownFns = showAllFns || beyondNamed ? fnNumbers : fnNumbers.filter((n) => n <= 12);
  const inertia = garage?.inertia ?? "";

  if (!canAdmin) {
    return (
      <div className="panel loco-settings">
        <div className="head"><h2>Bild<small>Lok {addr}</small></h2></div>
        <LocoPicture address={addr} version={garage?.imageVersion} run={run} />
        <p className="hint">Name, Funktionen und Fahrverhalten der Lok stellt ein Administrator ein.</p>
      </div>
    );
  }

  return (
    <div className="panel loco-settings">
      <div className="head"><h2>Einstellungen<small>Lok {addr}</small></h2></div>

      <section className="set-card">
        <h3>Allgemein</h3>
        <p className="hint">Name und Bild erscheinen in der Lok-Liste.</p>
        <div className="set-general">
          <LocoPicture address={addr} version={garage?.imageVersion} run={run} />
          <label>Name
            <input
              className="name"
              placeholder="z. B. BR 218"
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => name !== (garage?.name ?? "") && run(put(`/api/garage/${addr}`, { name }))}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
          </label>
        </div>
      </section>

      <section className="set-card">
        <h3>Fahrverhalten</h3>
        <p className="hint">Wie langsam die Lok auf die Zielgeschwindigkeit beschleunigt und bremst.</p>
        <div className="inertia-tiles" role="group" aria-label="Beschleunigung">
          {INERTIA_CHOICES.map((c) => (
            <button
              key={c.id || "sofort"} type="button" className={`inertia-tile ${inertia === c.id ? "active" : ""}`}
              aria-pressed={inertia === c.id}
              onClick={() => inertia !== c.id && run(put(`/api/garage/${addr}`, { inertia: c.id || null }))}
            >
              <InertiaCurve seconds={c.seconds} />
              <strong>{c.label}</strong>
              <small>{c.detail}</small>
            </button>
          ))}
        </div>
      </section>

      <section className="set-card">
        <h3>Funktionen</h3>
        <p className="hint">Namen und Symbole der Funktionstasten. Eine Vorlage füllt sie für ein bekanntes Modell aus.</p>
        <div className="row">
          <label>Vorlage
            <select value={presetId} onChange={(e) => setPresetId(e.target.value)}>
              <option value="">Modell wählen …</option>
              {LOCO_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.article} · {p.name}</option>)}
            </select>
          </label>
          <button disabled={!preset} onClick={applyPreset}>Übernehmen</button>
        </div>
        {preset?.note && <p className="hint">{preset.note}</p>}
        <div className="fn-grid editing">
          {shownFns.map((n) => (
            <div key={n} className="fn-edit">
              <span>F{n}</span>
              <FnIconPicker n={n} name={garage?.functionNames?.[n] ?? DEFAULT_FN_NAMES[n]} chosen={garage?.functionIcons?.[n]} onPick={(id) => saveFnIcon(n, id)} />
              <input key={garage?.functionNames?.[n] ?? ""} aria-label={`Name von F${n}`} defaultValue={garage?.functionNames?.[n] ?? (DEFAULT_FN_NAMES[n] ?? "")} placeholder="Name" maxLength={24} onBlur={(e) => saveFnName(n, e.target.value)} />
            </div>
          ))}
        </div>
        {!(showAllFns || beyondNamed) && fnNumbers.length > shownFns.length && (
          <div className="row tight"><button type="button" onClick={() => setShowAllFns(true)}>Alle {fnNumbers.length} Funktionen anzeigen</button></div>
        )}
        <label className="check">
          <input type="checkbox" checked={onlyNamed} onChange={(e) => { setOnlyNamed(e.target.checked); storeOnlyNamed(e.target.checked); }} />
          Unter „Fahren“ nur beschriftete Funktionen zeigen (gilt für alle Loks in diesem Browser)
        </label>
      </section>

      <CvValues addr={addr} state={state} run={run} />

      <details className="set-card set-expert">
        <summary><h3>Zentrale (Experten)</h3><span className="hint">Ausgabeformat, Abfragen und Binärzustand</span></summary>
        <div className="row">
          <label>Format <ModeSelect value={addr >= 256 ? "dcc" : state.modes.loco[addr]} onChange={(m) => run(put(`/api/loco/${addr}/mode`, { mode: m }))} /></label>
          <button onClick={() => run(api("GET", `/api/loco/${addr}/mode`))} title="Gespeichertes Format aus der Zentrale lesen">Format lesen</button>
          <button onClick={() => run(api("GET", `/api/loco/${addr}`))}>Lok abfragen</button>
        </div>
        <p className="hint">Das Ausgabeformat (DCC/Motorola) wird dauerhaft in der Zentrale gespeichert. Adressen ab 256 sind immer DCC.</p>
        <h4>Binärzustand</h4>
        <div className="row">
          <label>Nummer (29–32767) <input type="number" min={29} max={32767} value={binary} onChange={(e) => setBinary(Number(e.target.value))} /></label>
          <button onClick={() => run(post(`/api/loco/${addr}/binary-state`, { state: binary, on: true }))}>Ein</button>
          <button onClick={() => run(post(`/api/loco/${addr}/binary-state`, { state: binary, on: false }))}>Aus</button>
        </div>
        <h4>Lok entfernen</h4>
        <div className="row">
          <button
            className="danger"
            onClick={async () => await sure(`Lok ${addr} aus der Zentrale entfernen? Das Senden auf dem Gleis stoppt, bis ein neuer Fahr- oder Funktionsbefehl kommt.`) && run(post(`/api/loco/${addr}/purge`))}
          >Lok aus Zentrale entfernen</button>
        </div>
      </details>
    </div>
  );
}

const INERTIA_CHOICES = [
  { id: "", label: "Sofort", detail: "keine Verzögerung", seconds: 0 },
  { id: "rangier", label: "Rangierlok", detail: "ca. 15 s", seconds: 15 },
  { id: "reise", label: "Reisezug", detail: "ca. 40 s", seconds: 40 },
  { id: "gueter", label: "Schwerer Güterzug", detail: "ca. 70 s", seconds: 70 },
] as const;

/** Small symbol for a tile: the longer the acceleration, the flatter the line. */
function InertiaCurve({ seconds }: { seconds: number }) {
  const x = seconds === 0 ? 2 : 2 + Math.round((seconds / 70) * 40);
  return (
    <svg className="inertia-curve" viewBox="0 0 48 20" width="48" height="20" aria-hidden="true">
      <polyline points={`0,18 ${x - 2},18 ${x},2 48,2`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

/** Nummer und Name sind auch gemeinsam mit einem Symbol sichtbar. */
function FnButton({ n, name, icon, active, onToggle }: { n: number; name?: string; icon?: FnIconId; active: boolean; onToggle: () => void }) {
  const label = name ? `F${n} – ${name}` : `F${n}`;
  if (!icon) {
    return (
      <button data-use={`funktion-${n}`} className={`fn ${active ? "active" : ""}`} title={label} aria-pressed={active} onClick={onToggle}>
        <span className="fn-no">F{n}</span>
        {name ? <span className="fn-name">{name}</span> : null}
      </button>
    );
  }
  return (
    <button data-use={`funktion-${n}`} className={`fn has-icon ${active ? "active" : ""}`} title={label} aria-label={label} aria-pressed={active} onClick={onToggle}>
      <span className="fn-no">F{n}</span>
      <FnIcon id={icon} />
      {name && <span className="fn-name">{name}</span>}
    </button>
  );
}

/** Auswahl des Symbols einer Funktion: Vorschlag aus dem Namen, ein Symbol aus der Liste oder keines. */
function FnIconPicker({ n, name, chosen, onPick }: { n: number; name?: string; chosen?: string; onPick: (id: string | undefined) => void }) {
  const shown = fnIconFor(chosen, name);
  const close = (e: { currentTarget: HTMLElement }) => { (e.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open"); };
  return (
    <details className="fn-pick">
      <summary title={`Symbol für F${n} wählen`} aria-label={`Symbol für F${n} wählen`}>{shown ? <FnIcon id={shown} size={18} /> : <span className="fn-pick-none">–</span>}</summary>
      <div className="fn-pick-list" role="listbox" aria-label={`Symbole für F${n}`}>
        <button type="button" className={!chosen ? "active" : ""} title="Automatisch aus dem Namen" onClick={(e) => { onPick(undefined); close(e); }}>Auto</button>
        <button type="button" className={chosen === "none" ? "active" : ""} title="Kein Symbol" onClick={(e) => { onPick("none"); close(e); }}>Kein</button>
        {FN_ICON_IDS.map((id) => (
          <button key={id} type="button" className={chosen === id ? "active" : ""} title={fnIconLabel(id)} aria-label={fnIconLabel(id)} onClick={(e) => { onPick(id); close(e); }}><FnIcon id={id} size={20} /></button>
        ))}
      </div>
    </details>
  );
}

function Functions({ addr, state, run, garage }: { addr: number; state: StationState; run: Run; garage?: GarageLoco }) {
  const loco = state.locos.find((l) => l.address === addr);
  const [onlyNamed] = useState(onlyNamedStored);
  const names = { ...DEFAULT_FN_NAMES, ...(garage?.functionNames ?? {}) };
  const maxFn = loco && loco.functions.length > 29 ? 31 : 28;
  const all = Array.from({ length: maxFn + 1 }, (_, n) => n);
  const hiddenCount = onlyNamed ? all.filter((n) => !names[n]).length : 0;

  return (
    <div className="panel">
      <div className="head"><h2>Funktionen</h2></div>
      <div className="fn-grid">
        {all.filter((n) => !onlyNamed || names[n]).map((n) => (
          <FnButton
            key={n} n={n} name={names[n]} icon={fnIconFor(garage?.functionIcons?.[n], names[n])} active={!!loco?.functions[n]}
            onToggle={() => run(post(`/api/loco/${addr}/function/${n}`, { action: "toggle" }))}
          />
        ))}
      </div>
      {hiddenCount > 0 && <p className="hint">{hiddenCount} unbeschriftete Funktionen ausgeblendet – beschriften oder einblenden unter „Einstellungen“.</p>}
    </div>
  );
}
