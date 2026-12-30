import { client, isCommand, learnClock, resetClock, stamp } from "./command";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CameraZoneState, Layout } from "@openstellwerk/protocol/layout";
import type { TimetableSnapshot } from "@openstellwerk/timetable";

export type MonitorKind = "railcom" | "loconet" | "detectors" | "rmbus" | "boosters" | "clock";

export interface BoosterOutput {
  nid: number; outputPort: number; shortCircuit: boolean; trackVoltageOff: boolean; outputDisabled: boolean;
  railComActive: boolean; brakeGenerator: boolean; voltage: number; current: number; ts: number;
}

export interface BoosterSystemState {
  current: [number, number]; temperature: [number, number]; supplyVoltage: number; voltage: [number, number];
  trackVoltageOff: boolean; shortCircuit: [boolean, boolean]; outputDisabled: [boolean, boolean]; railComActive: [boolean, boolean];
}

export type DecoderState =
  | {
      kind: "switch"; voltage: number; current: number; address: number; address2: number; trackVoltageOff: boolean; shortCircuit: boolean; configMode: boolean;
      outputs: { state: string; config: string; dimm: number }[];
    }
  | {
      kind: "signal"; voltage: number; address: number; signalCount: number; trackVoltageOff: boolean; shortCircuit: boolean; configMode: boolean;
      outputsOn: boolean[]; outputsBlinking: boolean[];
      signals: { dccExt: number; aspectIndex: number; signalId: number; initAspect: number }[];
    };

export interface CvJobView {
  address: number; kind: "read" | "write"; track: "prog" | "main"; total: number; done: number; running: boolean;
  values: Record<number, number>; failed: Record<number, string>; written: number[]; open: number[]; error?: string;
}
export interface StationState {
  connected: boolean;
  host?: string;
  /** zuletzt erfolgreich verbundene Zentrale; bleibt über einen Neustart erhalten */
  lastHost?: string;
  lastPort?: number;
  hw?: { hwName: string; fwVersion: string; hwType: number; kind: "z21" | "booster" | "decoder" };
  serial?: number;
  firmwareVersion?: string;
  unlockCode?: string | number;
  power?: "off" | "on" | "shortCircuit" | "programming" | "emergencyStop";
  systemState?: { mainCurrent: number; progCurrent: number; temperature: number; supplyVoltage: number; vccVoltage: number };
  locos: { address: number; speed: number; forward: boolean; functions: boolean[]; emergencyStop: boolean; busy: boolean }[];
  turnouts: Record<number, string>;
  monitors: Record<MonitorKind, boolean>;
  railcom: { address: number; receiveCounter: number; errorCounter: number; speed?: number; qos?: number; ts: number }[];
  loconetDetectors: { feedbackAddress: number; occupied: boolean; locoAddress?: number; forward?: boolean; speed?: number; ts: number }[];
  canDetectors: {
    nid: number;
    moduleAddress: number;
    ports: { port: number; occupied: boolean; occupancyKnown?: boolean; voltage: boolean; overload: number; locos: { address: number; direction: string }[] }[];
    ts: number;
  }[];
  rmbus: { module: number; inputs: boolean[] }[];
  clock?: {
    time?: { weekday: number; hour: number; minute: number; second: number; rate: number; stopped: boolean; halted: boolean; settings: number };
    settings?: { settings: number; rate: number; startWeekday: number; startHour: number; startMinute: number };
  };
  canBoosters: { nid: number; name?: string; outputs: BoosterOutput[] }[];
  device?: { name?: string; link?: { hwId: number; fwVersion: string; mac: string; name: string }; boosterState?: BoosterSystemState; decoderState?: DecoderState };
  extAccessories: Record<number, number>;
  modes: { loco: Record<number, string>; turnout: Record<number, string> };
  garage: GarageLoco[];
  layout?: Layout;
  timetable?: TimetableSnapshot;
  achievements?: AchievementView;
  routeRun?: { routeId: string; done: number; total: number; running: boolean; error?: string };
  /** Interlocked routes that are not idle (mirrors RouteState of @openstellwerk/interlocking). */
  /** true while the built-in simulator stands in for a real command station */
  demo?: boolean;
  interlocking?: { routeId: string; status: "setting" | "set" | "running" | "fault"; since: number; message?: string }[];
  scan?: { running: boolean; from: number; to: number; current: number; found: number[]; error?: string };
  /** installierte und neueste Version (apps/server/src/update.ts) */
  /** Dateien, die der Server gerade nicht schreiben kann */
  unsavedFiles?: string[];
  update?: { current: string; latest?: string; available: boolean };
  /** Die Nutzung der Bedienelemente wird gezählt (usage.ts) */
  usage?: boolean;
  /** im Betrieb gestellte „Von – Nach“-Wege (Spiegel von LiveRoute in apps/server/src/layout.ts) */
  liveRoutes?: LiveRoute[];
  /** Abläufe mit Taster: Regeln der Anlage mit Auslöser „von Hand“ */
  macros?: { id: string; name: string }[];
  /** Stand des Plans der Anlage; ändert er sich, lädt der Browser den Plan neu */
  sceneryRev?: number;
  /** Stand der Lichter; ändert er sich, lädt der Browser /api/lighting neu */
  lightRev?: number;
  /** Stand der Kamerazonen; ändert er sich, lädt der Browser /api/zones neu. Fehlt, solange es nie Zonen gab */
  zonesRev?: number;
  /** Zonen der Kameras; fehlt `occupied`, ist die Zone unbekannt */
  cameraZones?: CameraZoneState[];
  /** Kamera-Programme, die sich am MQTT-Broker gemeldet haben (apps/server/src/vision.ts) */
  visionSources?: VisionSource[];
  /** Zielfahrten (Spiegel von apps/server/src/journeys.ts) */
  journeys?: Journey[];
  /** Loks, die der Server gerade fährt, und wie die letzten Fahrten endeten (apps/server/src/auto-drive.ts) */
  autoDrive?: { jobs: { trainId: string; address: number; routeId: string; phase: "waiting" | "driving" | "braking" }[]; results: { trainId: string; routeId: string; ok: boolean; text: string; ts: number }[] };
  /** Kennlinien je Lokadresse und die laufende Messreihe (apps/server/src/calibration.ts) */
  calibration?: { tables: Record<string, Calibration>; run?: MeasureView };
  /** laufender oder letzter Vorgang mit CV-Werten (apps/server/src/cv-job.ts) */
  cvJob?: CvJobView;
  /** Zielfahrstufe je Adresse, nur für Loks, deren Rampe (Trägheit) gerade läuft (apps/server/src/ramp.ts) */
  ramps?: Record<number, number>;
  /** Adressen, die der Server selbst befehligt hat: deren „busy“ heißt nicht „anderer Regler“ */
  ownLocos?: number[];
}

/** Identität im letzten Zustandsabzug. Ein Wechsel darf keine wartenden Aktionen übernehmen. */
export function stationKey(state?: StationState) {
  return state?.connected ? `${state.host}/${state.lastPort}/${state.serial}/${!!state.demo}` : undefined;
}

export interface LiveRoute {
  id: string; name: string; from: string; to: string; secured: boolean;
  steps: { tileId: string; state: number }[]; passes: [tileId: string, path: number][];
}

export interface Journey {
  id: string; trainId: string; targetBlockId: string; routeIds: string[]; leg: number;
  status: "waiting" | "set" | "done" | "failed" | "cancelled"; drive?: "forward" | "reverse"; reason?: string; since: number;
}
export interface SpeedPoint { step: number; cmPerSec: number }
export interface Calibration { scale: number; points: SpeedPoint[] }
export interface MeasureView { address: number; steps: number[]; index: number; phase?: "approach" | "measure" | "settle" | "return" | "runout"; running: boolean; results: SpeedPoint[]; error?: string }

export interface GarageLoco {
  address: number;
  name?: string;
  sources: ("scan" | "prog" | "manual" | "railcom" | "detector" | "active")[];
  functionNames: Record<number, string>;
  /** chosen pictogram per function (symbol id or "none"); absent = suggestion from the name */
  functionIcons?: Record<number, string>;
  lastSeen?: number;
  /** version of the loco's picture (ms timestamp); absent = no picture */
  imageVersion?: number;
  /** Trägheit beim Beschleunigen/Bremsen; absent = Fahrregler folgt sofort */
  inertia?: "rangier" | "reise" | "gueter";
}

export interface LocoNetLine {
  ts: number;
  direction: "rx" | "tx" | "lan";
  bytes: number[];
  decoded: { opcode: string; text: string; checksumOk: boolean };
}

export interface WireLine { dir: "tx" | "rx"; hex: string; message?: { type: string }; ts: number }

/** What to show when a request never reached the server (browsers only say "Load failed" or "Failed to fetch"). */
export const UNREACHABLE = "Der Server ist nicht erreichbar. Prüfe, ob dieses Gerät im selben Netz ist, und lade die Seite neu.";

/** So lange darf ein Bedienbefehl ohne Antwort bleiben, dann gilt er als nicht angekommen. */
export const COMMAND_TIMEOUT_MS = 4000;
const NO_ANSWER = "Der Server antwortet nicht, der Befehl ist vielleicht nicht angekommen. Prüfe die WLAN-Verbindung.";

/** fetch that reports a network failure in plain words; an aborted request stays an abort. */
export async function request(url: string, init?: RequestInit): Promise<Response> {
  try { return await fetch(url, init); } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new Error(UNREACHABLE);
  }
}

/** `signal` bricht eine lesende Anfrage ab; Bedienbefehle haben ihre eigene Zeitgrenze. */
export async function api<T = unknown>(method: string, url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const command = isCommand(method, url);
  const order = command ? stamp() : undefined;
  const abort = command ? new AbortController() : undefined;
  const timer = abort && setTimeout(() => abort.abort(), COMMAND_TIMEOUT_MS);
  let res: Response;
  let json;
  try {
    res = await request(url, {
      method,
      headers: { ...(body ? { "content-type": "application/json" } : {}), ...(order ? { "x-command": order } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      ...(abort ? { signal: abort.signal } : signal ? { signal } : {}),
    });
    json = await res.json().catch((e: Error) => {
      if (signal?.aborted) throw e;
      if (res.ok && method === "GET") throw new Error("Die Antwort des Servers kam nicht vollständig an."); // ein leerer Plan wäre falsch
      return {};
    });
  } catch (e) {
    throw abort?.signal.aborted ? new Error(NO_ANSWER) : e;
  } finally { clearTimeout(timer); }
  if (res.status === 401 && !url.startsWith("/api/login")) window.dispatchEvent(new Event("openstellwerk-unauthorized"));
  if (!res.ok) throw Object.assign(new Error(json.message ?? res.statusText), { status: res.status });
  return json as T;
}

/** Nothalt senden, bei fehlender Antwort sofort noch einmal: er ist beliebig oft wiederholbar. */
export async function sendEmergencyStop(tries = 3): Promise<void> {
  for (let i = 1; ; i++) {
    try { await api("POST", "/api/estop"); return; } catch (e) {
      if (i >= tries || (e as { status?: number }).status !== undefined) throw e; // the server did answer: repeating does not help
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

/** Ohne Nachricht vom Server (Herzschlag alle 1,5 s) gilt die Anzeige nach dieser Zeit als veraltet. */
const SILENCE_MS = 5000;

/** Live station state + wire log via WebSocket (auto-reconnects). */
export function useStation() {
  const [state, setState] = useState<StationState>();
  const [wire, setWire] = useState<WireLine[]>([]);
  const [loconet, setLoconet] = useState<LocoNetLine[]>([]);
  const [online, setOnline] = useState(false);
  const socket = useRef<WebSocket>();
  const wantsWire = useRef(false);
  /** Rohdaten nur anfordern, solange sie jemand ansieht. */
  const watchWire = useCallback((on: boolean) => {
    wantsWire.current = on;
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify({ wire: on }));
  }, []);
  const [fresh, setFresh] = useState(false);

  useEffect(() => {
    let ws: WebSocket | undefined;
    let timer: number | undefined;
    let closed = false;
    let lastMessage = Date.now();
    const open = () => {
      const s = (ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?client=${client}`));
      socket.current = s;
      lastMessage = Date.now();
      resetClock();
      let opened = false;
      s.onopen = () => { opened = true; if (!closed && ws === s) { setOnline(true); if (wantsWire.current) s.send(JSON.stringify({ wire: true })); } };
      s.onmessage = (e) => {
        if (closed || ws !== s) return;
        lastMessage = Date.now();
        const m = JSON.parse(e.data);
        if (m.kind === "beat") learnClock(m);
        else if (m.kind === "state") {
          setState(m.state);
          setFresh(true);
        }
        else if (m.kind === "loconet") setLoconet((l) => [...l.slice(-499), m.line]);
        else if (m.kind === "wires") setWire(m.wires);
        else if (m.kind === "wire") setWire((w) => [...w.slice(-299), m.wire]);
      };
      s.onclose = () => {
        if (closed || ws !== s) return;
        setOnline(false);
        setFresh(false);
        timer = window.setTimeout(open, 1500);
        // Refused instead of cut off: after a server restart the login is gone, and only an answered request says so (401 opens the login).
        if (!opened) void api("GET", "/api/state").catch(() => undefined);
      };
    };
    // A dead Wi-Fi link does not close the socket for minutes: silence is the only sign. Then lock the controls and connect anew.
    const watch = window.setInterval(() => {
      if (closed || !ws || ws.readyState >= WebSocket.CLOSING || Date.now() - lastMessage < SILENCE_MS) return;
      const dead = ws;
      setOnline(false);
      setFresh(false);
      open(); // replaces ws, so late events of the dead socket are ignored
      dead.close();
    }, 1000);
    const offline = () => {
      setOnline(false);
      setFresh(false);
      ws?.close();
    };
    window.addEventListener("offline", offline);
    open();
    return () => { closed = true; clearTimeout(timer); clearInterval(watch); window.removeEventListener("offline", offline); ws?.close(); };
  }, []);

  return { state, watchWire, wire, loconet, online, fresh, clearWire: () => setWire([]), clearLoconet: () => setLoconet([]) };
}

export interface Camera {
  id: string;
  name: string;
  kind: "mjpeg" | "snapshot" | "iframe";
  url: string;
  username?: string;
  hasPassword: boolean;
  refreshMs?: number;
  insecureTls?: boolean;
}

/** Spiegel von SourceView (apps/server/src/vision-eval.ts). `ageMs` ist das Alter des Bildes beim letzten Zustandsabzug, `lastReportAt` eine Uhrzeit des Servers. */
export interface VisionSource {
  name: string; online: boolean; software?: string; problem?: string; lastReportAt?: number;
  cameras: { id: string; ok: boolean; reason?: string; ageMs: number }[];
}

/** Lichter und ihre Geräte (Spiegel von apps/server/src/lighting.ts und wled.ts). `on` ist der Wunsch; ob es leuchtet, sagt nur `status` "ok". */
export type LightStatus = "none" | "ok" | "pending" | "offline" | "conflict" | "error";
export interface LightState { on: boolean; bri: number; color?: string }
export interface LightView extends LightState { status: LightStatus; message?: string }
export interface DeviceView { id: string; name: string; online: boolean; message?: string; ledCount?: number; version?: string }
export interface LightingView { rev: number; lights: Record<string, LightView>; devices: DeviceView[] }

/** Erfolge der Anlage (Spiegel von apps/server/src/achievements.ts). */
export interface SessionUser { id: string; name: string; displayName: string; role: "user" | "admin"; active: boolean; createdAt: number }

export interface AchievementView {
  score: number;
  maxScore: number;
  stats: { starts: number; stops: number; estops: number; departures: number };
  items: { id: string; title: string; text: string; points: number; progress: number; goal: number; unlockedAt?: number }[];
  seq: number;
  latest?: { id: string; title: string; text: string; points: number; by?: string };
  ranking: { userId: string; name: string; score: number }[];
}
