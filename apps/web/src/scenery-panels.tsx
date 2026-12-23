import { useEffect, useRef, useState } from "react";
import { LIGHT_KINDS, LIMITS, roomSlots, type Light, type ObjectKind, type Output, type Scenery, type SceneryObject, type Terrain, type Track } from "@openstellwerk/scenery";
import { api, type LightingView } from "./api";
import { kindName, LatestPatch } from "./light-data";
import { ROOFS } from "./light3d/build";
import { COLORS, WARM } from "./light3d/looks";
import {
  addLevel, addressClash, addressProblem, confirmKey, dropPost, formatLeds, ledClash, ledProblem, levelEmpty, lightPlace, maxAddress, needsConfirm, newId, nextLed, parseLeds, patchLevel, patchObject, patchTerrain, patchTrack, removeLevel, rotateObject, setBoard, setRooms, usualSize, type Confirmed, type Size,
} from "./scenery-edit";
import { UiIcon } from "./ui-icon";

/* Eigenschaften des Gewählten: Objekt mit Räumen und Anschluss, Gelände, Gleis, sonst Grundfläche und Ebenen. */

/** Mit gleichem `key` hintereinander bleibt es ein Schritt in „Rückgängig“. */
export type Change = (f: (s: Scenery) => Scenery, key?: string) => void;

const ROOF_NAMES: Record<string, string> = { ziegel: "Ziegelrot", schiefer: "Schiefergrau" };
const floorName = (f: number) => (f === 0 ? "Erdgeschoss" : `${f}. Stock`);

/** Zahlenfeld, das halb Getipptes stehen lässt. `late` übernimmt erst beim Verlassen oder mit Enter. */
function Num({ label, value, set, min, max, step = 1, late }: { label: string; value: number; set: (n: number) => void; min: number; max: number; step?: number; late?: boolean }) {
  const [text, setText] = useState<string>();
  const read = (t: string) => { const n = Math.round(Number(t.replace(",", ".")) * 10) / 10; return t.trim() !== "" && Number.isFinite(n) && (step < 1 || late || Number.isInteger(n)) ? n : undefined; };
  const leave = () => {
    const n = text === undefined ? undefined : read(text);
    if (n !== undefined) { const c = Math.max(min, Math.min(max, n)); if (c !== value) set(c); }
    setText(undefined);
  };
  return (
    <label>{label}
      <input type="number" inputMode="decimal" min={min} max={max} step={step} value={text ?? String(value)} onBlur={leave} onKeyDown={(e) => { if (e.key === "Enter") leave(); }}
        onChange={(e) => { setText(e.target.value); const n = read(e.target.value); if (!late && n !== undefined && n >= min && n <= max) set(n); }} />
    </label>
  );
}

function ColorField({ label, value, standard, set }: { label: string; value?: string; standard: string; set: (c?: string) => void }) {
  return (
    <label>{label}
      <span className="color-field">
        <input type="color" value={value ?? standard} onChange={(e) => set(e.target.value)} />
        <button type="button" disabled={!value} onClick={() => set(undefined)}>Standard</button>
      </span>
    </label>
  );
}

/** Vor dem Setzen: Was als Nächstes hingestellt wird und wie groß. Die Maße gelten, bis man sie ändert. */
export function NewPanel({ kind, size, set }: { kind: ObjectKind; size: Size; set: (s: Size) => void }) {
  const now = { ...usualSize(kind), rot: 0, ...size }, walls = kind === "house" || kind === "hall" || kind === "church", tree = kind === "tree";
  const turn = (by: number) => set({ ...size, rot: (now.rot + by + 360) % 360 });
  return (
    <div className="panel">
      <h2>{kindName({ kind } as SceneryObject)} setzen</h2>
      {kind === "lampGroup" ? <p className="hint">Die erste Leuchte steht, wo du tippst. Weitere kommen danach mit „Leuchte hinzufügen“ dazu.</p> : (
        <div className="form pair">
          <Num label={tree ? "Breite (cm)" : "Länge (cm)"} value={now.w} min={0.5} max={500} step={0.5} set={(w) => set({ ...size, w, ...(tree ? { d: w } : {}) })} />
          {!tree && <Num label={walls ? "Tiefe (cm)" : "Breite (cm)"} value={now.d} min={0.5} max={500} step={0.5} set={(d) => set({ ...size, d })} />}
          {now.floors !== undefined && <Num label="Etagen" value={now.floors} min={1} max={8} set={(floors) => set({ ...size, floors })} />}
          {!tree && (
            <label>Drehung {now.rot}°
              <span className="turn-keys">
                <button type="button" aria-label="15° nach links drehen" onClick={() => turn(-15)}>↺</button>
                <button type="button" aria-label="15° nach rechts drehen" onClick={() => turn(15)}>↻</button>
              </span>
            </label>
          )}
        </div>
      )}
      {Object.keys(size).length > 0 && <button type="button" className="wide-key" onClick={() => set({})}>Übliche Größe</button>}
    </div>
  );
}

export type SideTab = "rooms" | "looks";

export function ObjectPanel({ s, o, change, devices, leds, z21, duplicate, remove, posting, post, openRoom, setOpenRoom, toLevel, tab, setTab }: {
  s: Scenery; o: SceneryObject; change: Change; devices: Devices; leds: LedTexts; z21: Z21Checks; duplicate: () => void; remove: () => void; posting: boolean; post: (on: boolean) => void;
  openRoom?: string; setOpenRoom: (id?: string) => void; toLevel: (id: string) => void; tab: SideTab; setTab: (t: SideTab) => void;
}) {
  const patch = (p: Partial<SceneryObject>, key?: string) => change((d) => patchObject(d, o.id, p), key);
  const building = o.kind === "house" || o.kind === "hall", walls = building || o.kind === "church", lamps = o.kind === "lampGroup", posts = o.points?.length || 1;
  const wall = COLORS.mini[o.kind === "hall" ? "wall3" : walls ? "wall" : "street"];
  const lit = LIGHT_KINDS.includes(o.kind), looks = !lit || tab === "looks";
  return (
    <>
      <div className="panel">
        <h2>{kindName(o)}</h2>
        {lit && <div className="form"><label>Name <input value={o.name ?? ""} maxLength={60} placeholder={kindName(o)} onChange={(e) => patch({ name: e.target.value || undefined }, "name")} /></label></div>}
        <div className="row tight">
          <button type="button" onClick={duplicate}>Kopieren</button>
          <button type="button" className="danger" onClick={remove}>Löschen</button>
        </div>
      </div>
      {lit && (
        <div className="side-tabs" role="group" aria-label="Eigenschaften">
          {([["rooms", lamps ? "Licht" : "Räume"], ["looks", lamps ? "Leuchten" : "Aussehen"]] as const).map(([id, text]) => <button key={id} type="button" className={tab === id ? "active" : ""} aria-pressed={tab === id} onClick={() => setTab(id)}>{text}</button>)}
        </div>
      )}
      {looks ? <div className="panel">
        <h2>{lamps ? "Leuchten" : lit ? "Aussehen" : "Maße"}</h2>
        <div className="form pair">
          {!lamps && <Num label={o.kind === "tree" ? "Breite (cm)" : "Länge (cm)"} value={o.w} min={0.5} max={500} step={0.5} set={(w) => patch(o.kind === "tree" ? { w, d: w } : { w }, "w")} />}
          {!lamps && o.kind !== "tree" && <Num label={walls ? "Tiefe (cm)" : "Breite (cm)"} value={o.d} min={0.5} max={500} step={0.5} set={(d) => patch({ d }, "d")} />}
          {building && <Num label="Etagen" value={o.floors ?? (o.kind === "hall" ? 1 : 2)} min={1} max={8} set={(floors) => patch({ floors }, "floors")} />}
          {walls && (
            <label>Dach
              <select value={o.roof ?? (o.kind === "hall" ? "schiefer" : "ziegel")} onChange={(e) => patch({ roof: e.target.value })}>
                {Object.keys(ROOFS).map((r) => <option key={r} value={r}>{ROOF_NAMES[r] ?? r}</option>)}
              </select>
            </label>
          )}
          {!lamps && o.kind !== "tree" && <ColorField label={walls ? "Wandfarbe" : "Farbe"} value={o.color} standard={wall} set={(color) => patch({ color }, "color")} />}
          {o.kind !== "tree" && (
            <label>Drehung {o.rot}°
              <span className="turn-keys">
                <button type="button" aria-label="15° nach links drehen" onClick={() => change((d) => rotateObject(d, o.id, -15))}>↺</button>
                <button type="button" aria-label="15° nach rechts drehen" title="Taste R" onClick={() => change((d) => rotateObject(d, o.id, 15))}>↻</button>
              </span>
            </label>
          )}
          {s.levels.length > 1 && (
            <label className="wide">Ebene
              <select value={o.levelId} onChange={(e) => toLevel(e.target.value)}>{s.levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
            </label>
          )}
        </div>
        {lamps && (
          <>
            <button type="button" className={`wide-key${posting ? " active" : ""}`} aria-pressed={posting} onClick={() => post(!posting)}>Leuchte hinzufügen</button>
            <p className="hint">{posts === 1 ? "1 Leuchte" : `${posts} Leuchten, sie schalten gemeinsam.`}{posts > 1 && <> <button type="button" className="linkish" onClick={() => change((d) => dropPost(d, o.id))}>Letzte wegnehmen</button></>}</p>
          </>
        )}
      </div> : <RoomsPanel s={s} o={o} change={change} devices={devices} leds={leds} z21={z21} open={openRoom} setOpen={setOpenRoom} />}
    </>
  );
}

const ANY = "auto";
/** Welche Fenster zum Raum gehören, als eine Auswahl: „auto“ oder Etage und Teil. */
function windowChoices(o: SceneryObject): [string, string][] {
  if (o.kind === "church") return [["0 left", "Turm"], ["0 right", "Kirchenschiff"], ["0 all", "Turm und Schiff"]];
  return Array.from({ length: o.floors ?? (o.kind === "hall" ? 1 : 2) }, (_, f) => ([["all", "ganz"], ["left", "links"], ["right", "rechts"]] as const).map(([p, t]): [string, string] => [`${f} ${p}`, `${floorName(f)} ${t}`])).flat();
}

function RoomsPanel({ s, o, change, devices, leds, z21, open, setOpen }: { s: Scenery; o: SceneryObject; change: Change; devices: Devices; leds: LedTexts; z21: Z21Checks; open?: string; setOpen: (id?: string) => void }) {
  const opened = useRef<HTMLLIElement>(null);
  useEffect(() => { opened.current?.scrollIntoView({ block: "nearest" }); }, [open]);
  const rooms = s.lights.filter((l) => l.objectId === o.id), lamps = o.kind === "lampGroup", choices = windowChoices(o);
  const slots = roomSlots(o.kind === "church" ? 1 : o.floors ?? (o.kind === "hall" ? 1 : 2), rooms);
  const rewrite = (f: (rooms: Light[]) => Light[], key?: string) => change((d) => setRooms(d, o.id, f(d.lights.filter((l) => l.objectId === o.id))), key);
  const add = () => {
    const id = newId(), taken = new Set(rooms.map((r) => r.name));
    let n = rooms.length + 1;
    while (taken.has(`Raum ${n}`)) n++;
    rewrite((list) => [...list, { id, objectId: o.id, name: lamps ? "Alle Leuchten" : `Raum ${n}` }]);
    setOpen(id);
  };
  return (
    <div className="panel">
      <h2>{lamps ? "Licht" : "Räume"}</h2>
      <ul className="room-list">
        {rooms.map((r, i) => {
          const patch = (p: Partial<Light>, key?: string) => rewrite((list) => list.map((l) => {
            if (l.id !== r.id) return l;
            const n = { ...l, ...p };
            for (const k of Object.keys(p) as (keyof Light)[]) if (p[k] === undefined) delete n[k];
            return n;
          }), key && `${key} ${r.id}`);
          const own = r.floor === undefined ? ANY : `${r.floor} ${r.part ?? "all"}`, auto = slots[i]!;
          const clash = ledClash(s, r), twin = addressClash(s, r), bad = r.output?.type === "wled" ? leds.bad[r.id] !== undefined : !!addressProblem(r.output);
          return (
            <li key={r.id} ref={open === r.id ? opened : undefined} className={open === r.id ? "open" : ""}>
              <button type="button" className="room-key" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? undefined : r.id)}>
                <span>{r.name || "Ohne Namen"}</span>
                <small className={clash || twin || bad ? "warn" : ""}>{clash ? `LED ${clash.led} doppelt` : twin ? `${outputText(r)} doppelt` : bad && r.output?.type === "wled" ? "LEDs unlesbar" : outputText(r, devices.list)}</small>
              </button>
              {open === r.id && (
                <div className="form">
                  <label>Name <input value={r.name} maxLength={60} className={r.name.trim() ? "" : "invalid"} onChange={(e) => patch({ name: e.target.value }, "room")} /></label>
                  {!lamps && (
                    <label>Fenster
                      <select value={own} onChange={(e) => { const [f, part] = e.target.value.split(" "); patch(e.target.value === ANY ? { floor: undefined, part: undefined } : { floor: Number(f), part: part as Light["part"] }); }}>
                        <option value={ANY}>automatisch{own === ANY ? ` (${choices.find(([v]) => v === `${auto.floor} ${auto.part}`)?.[1] ?? "geteilt"})` : ""}</option>
                        {choices.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
                      </select>
                    </label>
                  )}
                  <ColorField label="Lichtfarbe" value={r.color} standard={WARM} set={(color) => patch({ color }, "glow")} />
                  <Connection s={s} light={r} count={lamps ? o.points?.length || 1 : 1} devices={devices} leds={leds} z21={z21} set={(output, key) => patch({ output }, key)} />
                  {clash && <p className="hint warn" role="alert">LED {clash.led} gehört schon zu {lightPlace(s, clash.light)}. So lässt sich der Plan nicht speichern.</p>}
                  {twin && <p className="hint warn" role="alert">Diese Adresse gehört schon zu {lightPlace(s, twin)}. So lässt sich der Plan nicht speichern.</p>}
                  <button type="button" className="danger" onClick={() => { rewrite((list) => list.filter((l) => l.id !== r.id)); setOpen(undefined); }}>{lamps ? "Licht entfernen" : "Raum entfernen"}</button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!(lamps && rooms.length) && <button type="button" className="wide-key" disabled={s.lights.length >= LIMITS.lights} onClick={add}>{lamps ? "Licht hinzufügen" : "Raum hinzufügen"}</button>}
    </div>
  );
}

/* ---- Anschluss ---- */

interface Device { id: string; name: string; kind: string; host: string }
export interface Devices { list?: Device[]; error?: string }
/** Lädt die Lichtgeräte, bei jeder neuen Auswahl noch einmal: Inzwischen kann eins dazugekommen sein. */
export function useDevices(selected?: string): Devices {
  const [devices, setDevices] = useState<Devices>({});
  useEffect(() => { api<Device[]>("GET", "/api/light-devices").then((list) => setDevices({ list }), (e: Error) => setDevices((d) => ({ ...d, error: e.message }))); }, [selected]);
  return devices;
}

/** Unlesbare LED-Eingaben je Raum: Sie stehen nicht im Plan, dürfen beim Speichern aber nicht übersehen werden. */
export interface LedTexts { bad: Record<string, string>; set: (lightId: string, text: string | undefined) => void }

/** Gespeicherter Plan und die Haken zu neuen Z21-Adressen. */
export interface Z21Checks { saved: Scenery; confirmed: Confirmed; confirm: (key: string, on: boolean) => void }

function outputText({ output: o }: Light, devices: Device[] = []): string {
  if (!o) return "nicht angeschlossen";
  if (o.type !== "wled") return `Z21, Adresse ${o.address || "fehlt"}`;
  return `${devices.find((d) => d.id === o.deviceId)?.name ?? "WLED"}, LED ${formatLeds(o.leds)}`;
}

/** Womit der Raum leuchtet. Die Auswahl nennt je Ziel einen Eintrag (`Art:Id`), weitere Arten kommen als eigene Einträge dazu. */
function Connection({ s, light, count, devices, leds, z21, set }: { s: Scenery; light: Light; count: number; devices: Devices; leds: LedTexts; z21: Z21Checks; set: (o: Light["output"], key?: string) => void }) {
  const o = light.output, list = devices.list ?? [];
  const value = !o ? "" : o.type === "wled" ? `wled:${o.deviceId}` : o.type;
  const known = o?.type !== "wled" || list.some((d) => d.id === o.deviceId);
  const choose = (v: string) => {
    leds.set(light.id, undefined);
    if (!v) { set(undefined); return; }
    if (v === "turnout" || v === "ext") {
      const address = o && o.type !== "wled" ? o.address : 0;
      set(v === "ext" ? { type: v, address, on: 1, off: 0 } : { type: v, address });
      return;
    }
    const deviceId = v.slice(v.indexOf(":") + 1), from = Math.min(nextLed(s, deviceId), 1200 - count);
    set({ type: "wled", deviceId, leds: [[from, from + count - 1]] });
  };
  /** Was der Plan nicht annimmt, steht wie eine falsche Eingabe mit Meldung im LED-Feld. */
  const take = (n: number) => {
    if (o?.type !== "wled") return;
    const next: [number, number][] = [...o.leds, [n, n]], text = formatLeds(next);
    if (ledProblem(text)) leds.set(light.id, text); else set({ ...o, leds: next }, "leds");
  };
  return (
    <>
      <label>Anschluss
        <select value={value} onChange={(e) => choose(e.target.value)}>
          <option value="">nicht angeschlossen</option>
          {!known && <option value={value}>{devices.list ? "Gerät fehlt" : "WLED"}</option>}
          {list.map((d) => <option key={d.id} value={`wled:${d.id}`}>{d.name}</option>)}
          <option value="turnout">Z21-Schaltdecoder</option>
          <option value="ext">Z21 DCCext</option>
        </select>
      </label>
      {o?.type === "wled" && <Leds key={o.deviceId} leds={o.leds} bad={leds.bad[light.id]} setBad={(t) => leds.set(light.id, t)} set={(next) => set({ ...o, leds: next }, "leds")} />}
      {o?.type === "wled" && known && <LedFinder key={`find ${o.deviceId}`} deviceId={o.deviceId} canTake={leds.bad[light.id] === undefined} own={(n) => o.leds.some(([a, b]) => a <= n && n <= b)} take={take} />}
      {o && o.type !== "wled" ? <Z21Output o={o} light={light} z21={z21} set={set} />
        : devices.error ? <p className="hint warn">Lichtgeräte konnten nicht geladen werden: {devices.error}</p>
        : devices.list?.length === 0 && <p className="hint">Es ist noch kein Lichtgerät eingerichtet. Der Raum lässt sich trotzdem anlegen und später anschließen.</p>}
    </>
  );
}

/** Lampe an der Zentrale. Jede neue oder geänderte Adresse braucht den Haken, sonst stünde hier leicht die einer Weiche. */
function Z21Output({ o, light, z21, set }: { o: Exclude<Output, { type: "wled" }>; light: Light; z21: Z21Checks; set: (o: Output, key?: string) => void }) {
  const problem = addressProblem(o);
  return (
    <>
      <label>Adresse
        <input inputMode="numeric" autoComplete="off" value={o.address || ""} placeholder={`1 bis ${maxAddress(o.type)}`} className={problem ? "invalid" : ""}
          onChange={(e) => set({ ...o, address: Number(e.target.value.replace(/\D/g, "").slice(0, 5)) }, "address")} />
        {problem && o.address > 0 && <span className="warn" role="alert">{problem}</span>}
      </label>
      {o.type === "ext" ? (
        <div className="form pair">
          <Num label="Wert für an" value={o.on} min={0} max={255} set={(on) => set({ ...o, on }, "on")} />
          <Num label="Wert für aus" value={o.off} min={0} max={255} set={(off) => set({ ...o, off }, "off")} />
        </div>
      ) : <label className="check"><input type="checkbox" checked={!!o.invert} onChange={(e) => set({ type: o.type, address: o.address, ...(e.target.checked ? { invert: true } : {}) })} /> An und aus vertauschen</label>}
      {needsConfirm(light, z21.saved) && (
        <label className="check"><input type="checkbox" disabled={!!problem} checked={z21.confirmed.has(confirmKey(light))} onChange={(e) => z21.confirm(confirmKey(light), e.target.checked)} /> An dieser Adresse hängt nur diese Lampe, keine Weiche und kein Signal</label>
      )}
      <p className="hint">Der Decoder muss den Zustand nach dem kurzen Impuls selbst halten. Die Lampe kennt nur an und aus.</p>
    </>
  );
}

/** „LED suchen“: Jeder Schritt lässt die Nummer am Gerät 3 s weiß leuchten; ein Knopf trägt die gefundene Nummer in die LEDs des Raums ein. */
function LedFinder({ deviceId, canTake, own, take }: { deviceId: string; canTake: boolean; own: (led: number) => boolean; take: (led: number) => void }) {
  const [text, setText] = useState("0");
  const [count, setCount] = useState<number>();
  const [problem, setProblem] = useState<string>();
  const [shown, setShown] = useState<number>();
  const ask = useRef(0), timer = useRef<ReturnType<typeof setTimeout>>(), want = useRef(-1), queue = useRef(new LatestPatch<{ led: number }>(0));
  useEffect(() => {
    api<LightingView>("GET", "/api/lighting").then((v) => setCount(v.devices.find((d) => d.id === deviceId)?.ledCount), () => undefined);
    return () => { ask.current++; want.current = -1; clearTimeout(timer.current); };
  }, [deviceId]);
  const last = count === undefined ? 1199 : count - 1;
  /** Höchstens eine Anfrage unterwegs; schnelle Schritte lassen nur die zuletzt gewählte LED nachrücken. */
  const send = ({ led }: { led: number }) => api("POST", `/api/light-devices/${deviceId}/identify`, { led }).then(
    () => { if (want.current === led) setShown(led); },
    (e: Error) => { if (want.current === led) setProblem(e.message); },
  );
  const light = (led: number, wait = 0) => {
    ask.current++;
    want.current = led;
    clearTimeout(timer.current);
    setProblem(undefined); setShown(undefined);
    timer.current = setTimeout(() => queue.current.push({ led }, send), wait);
  };
  const value = /^\d{1,4}$/.test(text.trim()) ? Number(text) : undefined;
  const step = (d: number) => { const n = Math.max(0, Math.min(last, (value ?? 0) + d)); setText(String(n)); light(n); };
  const type = (t: string) => {
    setText(t);
    const n = /^\d{1,4}$/.test(t.trim()) ? Number(t) : undefined;
    if (n === undefined) { want.current = -1; clearTimeout(timer.current); setProblem("Bitte eine ganze Zahl eintragen."); setShown(undefined); }
    else if (n > last) { want.current = -1; clearTimeout(timer.current); setShown(undefined); setProblem(`Das Gerät hat nur ${count} LEDs (0 bis ${last}).`); }
    else light(n, 400);
  };
  return (
    <div className="led-finder">
      <label>LED suchen
        <span className="stepper">
          <button type="button" aria-label="Eine LED zurück" disabled={!value} onClick={() => step(-1)}>−</button>
          <input inputMode="numeric" value={text} autoComplete="off" onChange={(e) => type(e.target.value)} />
          <button type="button" aria-label="Eine LED weiter" disabled={value !== undefined && value >= last} onClick={() => step(1)}>+</button>
        </span>
      </label>
      <button type="button" disabled={shown === undefined || !canTake || own(shown)} title={!canTake ? "Erst die LEDs des Raums berichtigen" : shown !== undefined && own(shown) ? "Gehört schon zu diesem Raum" : "Nummer zu den LEDs des Raums hinzufügen"} onClick={() => take(shown!)}>{shown === undefined ? "LED übernehmen" : `LED ${shown} übernehmen`}</button>
      {problem ? <span className="warn" role="alert">{problem}</span> : shown !== undefined && <span className="hint" role="status">LED {shown} leuchtet 3 Sekunden weiß.</span>}
    </div>
  );
}

/** Lesbares gilt sofort; Unlesbares bleibt nach dem Verlassen mit Meldung stehen, bis es berichtigt ist. */
function Leds({ leds, bad, setBad, set }: { leds: [number, number][]; bad?: string; setBad: (t: string | undefined) => void; set: (l: [number, number][]) => void }) {
  const [text, setText] = useState<string>();
  const type = (t: string) => {
    setText(t);
    try { set(parseLeds(t)); setBad(undefined); } catch { setBad(t); }
  };
  const problem = text === undefined && bad !== undefined ? ledProblem(bad) : undefined;
  const leave = () => setText(undefined);
  return (
    <label>LEDs, gezählt ab 0 wie in WLED
      <input value={text ?? bad ?? formatLeds(leds)} className={problem ? "invalid" : ""} autoComplete="off" onBlur={leave} onKeyDown={(e) => { if (e.key === "Enter") leave(); }} onChange={(e) => type(e.target.value)} />
      {problem && <span className="warn" role="alert">{problem}</span>}
    </label>
  );
}

/* ---- Grundfläche, Ebenen, Gelände und Gleise ---- */

export function TerrainPanel({ t, change, remove }: { t: Terrain; change: Change; remove: () => void }) {
  return (
    <div className="panel">
      <h2>Gelände</h2>
      <div className="form pair">
        <Num label="Höhe (cm)" value={t.height} min={0.5} max={300} step={0.5} set={(height) => change((s) => patchTerrain(s, t.id, { height }), "height")} />
        <Num label="Beginnt bei (cm)" value={t.z} min={-300} max={300} step={0.5} set={(z) => change((s) => patchTerrain(s, t.id, { z }), "z")} />
      </div>
      <p className="hint">Häuser und Bäume darauf gehen mit.</p>
      <button type="button" className="danger" onClick={remove}>Löschen</button>
    </div>
  );
}

export function TrackPanel({ t, change, remove }: { t: Track; change: Change; remove: () => void }) {
  return (
    <div className="panel">
      <h2>Gleis</h2>
      <div className="form"><label className="check"><input type="checkbox" checked={t.closed} disabled={t.points.length < 3} onChange={(e) => change((s) => patchTrack(s, t.id, { closed: e.target.checked }))} /> Zum Kreis geschlossen</label></div>
      <p className="hint">Gleise sind im Plan nur Bild, geschaltet wird im Stellwerk.</p>
      <button type="button" className="danger" onClick={remove}>Löschen</button>
    </div>
  );
}

export function BoardPanel({ s, levelId, change, pick, addedLevel }: { s: Scenery; levelId: string; change: Change; pick: (id: string) => void; addedLevel: (id: string) => void }) {
  const paths = [...s.terrain.filter((t) => t.levelId === levelId).map((t, i) => ({ id: t.id, name: `Gelände ${i + 1}`, text: `${t.height} cm hoch` })),
    ...s.tracks.filter((t) => t.levelId === levelId).map((t, i) => ({ id: t.id, name: `Gleis ${i + 1}`, text: t.closed ? "Kreis" : "offen" }))];
  return (
    <>
      <div className="panel">
        <h2>Grundfläche</h2>
        <div className="form pair">
          <Num label="Breite (cm)" value={s.board.w} min={1} max={LIMITS.board} late set={(w) => change((d) => setBoard(d, { ...d.board, w }))} />
          <Num label="Tiefe (cm)" value={s.board.d} min={1} max={LIMITS.board} late set={(d) => change((p) => setBoard(p, { ...p.board, d }))} />
        </div>
      </div>
      <div className="panel">
        <h2>Ebenen</h2>
        {s.levels.map((l) => (
          <div className="form level-row" key={l.id}>
            <label>Name <input value={l.name} maxLength={60} className={l.name.trim() ? "" : "invalid"} onChange={(e) => change((d) => patchLevel(d, l.id, { name: e.target.value }), `level ${l.id}`)} /></label>
            <Num label="Höhe (cm)" value={l.z} min={-300} max={300} set={(z) => change((d) => patchLevel(d, l.id, { z }), `height ${l.id}`)} />
            {s.levels.length > 1 && <button type="button" className="danger" disabled={!levelEmpty(s, l.id)} aria-label={`Ebene ${l.name} löschen`} title={levelEmpty(s, l.id) ? "Ebene löschen" : "Nur leere Ebenen lassen sich löschen"} onClick={() => change((d) => removeLevel(d, l.id))}><UiIcon name="close" /></button>}
          </div>
        ))}
        <button type="button" className="wide-key" onClick={() => change((d) => { const made = addLevel(d); addedLevel(made.id); return made.scenery; })}>Ebene hinzufügen</button>
      </div>
      {paths.length > 0 && (
        <div className="panel">
          <h2>Gelände und Gleise</h2>
          <ul className="room-list">
            {paths.map((p) => <li key={p.id}><button type="button" className="room-key" onClick={() => pick(p.id)}><span>{p.name}</span><small>{p.text}</small></button></li>)}
          </ul>
        </div>
      )}
    </>
  );
}
