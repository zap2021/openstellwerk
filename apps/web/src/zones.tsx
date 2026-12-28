import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cameraZone, type CameraZoneState, type Layout, type Tile } from "@openstellwerk/protocol/layout";
import { api, type Camera, type StationState, type VisionSource } from "./api";
import { useCameras } from "./camera";
import { LoadFailed } from "./load-failed";
import { agreed, inOrder, waiting } from "./mqtt";
import { dateTime } from "./system";
import { useUnsaved } from "./unsaved";
import { fitRect, hitPoint, insertAfter, MAX_CORNERS, mouseReleased, part, pinchPhase, reveal, scrollFor, shapeProblem, toRelative, zoneLabel, type P } from "./zone-shape";
import { ZoomBar } from "./zoom-bar";

/*
 * Kamerazonen: Vielecke im Bild einer Kamera, die im Gleisbild als Melder dienen. Hier stehen die Seite zum Zeichnen, die
 * Auswahl im Gleisbild-Editor und die Übersicht unter Diagnose → Melder.
 */

type Run = (p: Promise<unknown>) => Promise<void>;
type Mode = "occupancy" | "identity";
/** Spiegel von Zone (apps/server/src/vision-eval.ts). */
export interface Zone { id: string; name: string; cameraId: string; mode: Mode; polygon: P[] }
/** Ohne `id`: noch nicht angelegt. */
type Draft = Omit<Zone, "id"> & { id?: string };

const MODES: [Mode, string, string][] = [
  ["occupancy", "Belegt und frei", "Die Kamera ersetzt hier einen Besetztmelder."],
  ["identity", "Nur Lok erkennen", "Belegt und frei meldet ein anderer Melder im selben Block."],
];
/** Gleicher Inhalt? Die Reihenfolge der Felder ist beim Server eine andere. */
export const sameZone = (a: Draft, b: Draft) => a.name === b.name && a.cameraId === b.cameraId && a.mode === b.mode && JSON.stringify(a.polygon) === JSON.stringify(b.polygon);

/* ---------- Texte ---------- */

export const zoneWord = (z?: Pick<CameraZoneState, "occupied">) => (z?.occupied === undefined ? "unbekannt" : z.occupied ? "belegt" : "frei");
const zoneClass = (z?: Pick<CameraZoneState, "occupied">) => (z?.occupied === undefined ? "unknown" : z.occupied ? "busy" : "free");

export const locoNames = (locos: { address: number }[], garage: StationState["garage"]) =>
  locos.map(({ address }) => { const name = garage.find((l) => l.address === address)?.name; return name ? `${name} (${address})` : `Lok ${address}`; }).join(", ");

/** Warum von einer Kamera nichts kommt; undefined, wenn eine Software sie auswertet. */
export function cameraNote(cameraId: string, sources: VisionSource[] | undefined): string | undefined {
  if (!sources?.length) return "Noch keine Kamera-Software hat sich gemeldet. Einen Zugang für sie legst du unter „MQTT-Zugänge“ an.";
  const views = sources.flatMap((s) => { const camera = s.cameras.find((c) => c.id === cameraId); return camera ? [{ s, camera }] : []; });
  if (!views.length) return "Keine Kamera-Software wertet diese Kamera aus.";
  if (views.some(({ s, camera }) => s.online && camera.ok && !s.problem)) return undefined;
  const { s, camera } = views.find((v) => v.s.online) ?? views[0]!;
  if (!s.online) return `„${s.name}“ meldet nichts.${s.problem ? ` ${s.problem}` : ""}`;
  return camera.ok ? `„${s.name}“: ${s.problem}` : `„${s.name}“ hat kein brauchbares Bild${camera.reason ? `: ${camera.reason}` : ""}`;
}

/** Felder des Gleisbilds mit dieser Zone, benannt wie in den Meldungen des Servers. */
export const fieldsOf = (layout: Layout | undefined, zone: string, except?: string): string[] => (layout?.tiles ?? [])
  .filter((t) => t.id !== except && t.feedback?.bus === "camera" && t.feedback.zone === zone)
  .map((t) => (t.label ? `„${t.label}“` : `Spalte ${t.x + 1}, Zeile ${t.y + 1}`));
const short = (list: string[]) => (list.length > 3 ? `${list.slice(0, 2).join("; ")} und ${list.length - 2} weitere` : list.join("; "));

/** Was ein Block an Meldern hat. Zonen, die nur Loks erkennen, zählen nicht: Sie machen ihn weder belegt noch frei. */
export function detectors(layout: Layout, block: { tileIds: string[] }, live: Pick<StationState, "cameraZones">): "none" | "identity" | "some" {
  let identity = false;
  for (const t of layout.tiles) {
    if (!t.feedback || !block.tileIds.includes(t.id) || (t.feedback.bus === "camera" && !t.feedback.zone)) continue;
    if (cameraZone(t, live as StationState)?.mode !== "identity") return "some";
    identity = true;
  }
  return identity ? "identity" : "none";
}

/** Auswahl im Gleisbild; die Kamera steht nur dabei, wenn die Zonen zu mehreren gehören. */
export function zoneChoices(zones: Zone[], /** fehlt, solange nicht geladen */ cameras: { id: string; name: string }[] | undefined): { id: string; label: string }[] {
  const several = !!cameras && new Set(zones.map((z) => z.cameraId)).size > 1;
  return zones.map((z) => ({ id: z.id, label: several ? `${z.name} (${cameras.find((c) => c.id === z.cameraId)?.name ?? "Kamera fehlt"})` : z.name }));
}

/* ---------- Laden ---------- */

/** Ändert sich, sobald im Zustand andere Zonen stehen: andere Zonen, anderer Modus oder eine neue Änderungsnummer des Servers. */
export const zonesKey = (live: { cameraZones?: { id: string; mode: string }[]; zonesRev?: number } | undefined) => JSON.stringify([live?.zonesRev, live?.cameraZones?.map((z) => [z.id, z.mode])]);

/** Hinweis am offenen Entwurf, wenn die Zone auf dem Server nicht mehr so aussieht wie beim Öffnen. */
export function staleNote(zones: Zone[], base: Draft): string | undefined {
  if (!base.id) return undefined;
  const now = zones.find((z) => z.id === base.id);
  if (!now) return "Diese Zone wurde inzwischen auf einem anderen Gerät gelöscht.";
  return sameZone(now, base) ? undefined : "Diese Zone wurde inzwischen auf einem anderen Gerät geändert. Beim Speichern fragt dich die Seite, ob du sie überschreibst.";
}

/** Zonen vom Server; neu geladen wird, sobald im Zustand andere Zonen stehen. */
function useZones(live: (Pick<StationState, "cameraZones"> & { zonesRev?: number }) | undefined) {
  const [zones, setZones] = useState<Zone[]>();
  const [error, setError] = useState<string>();
  const [order] = useState(inOrder);
  const load = useCallback(() => {
    const valid = order.ask();
    return api<Zone[]>("GET", "/api/zones").then((z) => { if (valid()) { setZones(z); setError(undefined); } }, (e) => { if (valid()) setError((e as Error).message); });
  }, [order]);
  const key = zonesKey(live);
  useEffect(() => { void load(); }, [load, key]);
  /** Nach einer Änderung: Was vorher abgefragt wurde, ist überholt. */
  const reload = useCallback(() => { order.outdate(); return load(); }, [order, load]);
  return { zones, error, reload };
}

interface Still { of: string; src: string; width: number; height: number; at: number }

/** Ein Einzelbild der Kamera. Auch vom Live-Video bleibt nur das erste Bild; danach ist die Verbindung zu. */
function useStill(cam?: Camera) {
  const [asked, setAsked] = useState(0);
  const [still, setStill] = useState<Still>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const of = cam && cam.kind !== "iframe" ? `${cam.id} ${cam.kind} ${cam.url}` : undefined;
  useEffect(() => {
    setProblem(undefined);
    setBusy(!!of);
    if (!of) return;
    const feed = `/api/camera/${cam!.id}/feed`, img = new Image(), ctl = new AbortController();
    const stop = () => { clearInterval(soon); clearTimeout(late); img.onload = img.onerror = null; img.src = ""; ctl.abort(); };
    const fail = (text: string) => { stop(); setBusy(false); setProblem(text); };
    /** false: Es ist noch nicht das ganze Bild da. */
    const take = () => {
      if (!img.naturalWidth) return false;
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
      const c = canvas.getContext("2d")!;
      try { c.drawImage(img, 0, 0); } catch { return false; }
      // Was noch fehlt, bleibt durchsichtig und würde schwarz; geladen wird von oben nach unten.
      if (c.getImageData(0, canvas.height - 1, canvas.width, 1).data.every((v) => v === 0)) return false;
      const src = canvas.toDataURL("image/jpeg", 0.9);
      stop();
      setStill({ of, src, width: canvas.width, height: canvas.height, at: Date.now() });
      setBusy(false);
      return true;
    };
    // Manche Browser melden ein Live-Video nie als geladen, zeigen aber schon ein Bild.
    const video = cam!.kind === "mjpeg", since = Date.now();
    const soon = setInterval(() => { if (video && Date.now() - since > 4000) take(); }, 500);
    const late = setTimeout(() => { if (!video || !take()) fail("Die Kamera schickt kein vollständiges Bild."); }, 12_000);
    img.onload = () => { if (!take() && !video) fail("Das Bild konnte nicht dargestellt werden."); };
    img.onerror = () => {
      clearInterval(soon); clearTimeout(late);
      // Das Bild nennt keinen Grund, der Server schon.
      fetch(feed, { signal: ctl.signal })
        .then(async (r) => fail(r.ok ? "Das Bild konnte nicht dargestellt werden." : ((await r.json().catch(() => ({}))).message ?? `Der Server antwortet mit ${r.status}.`)))
        .catch(() => { if (!ctl.signal.aborted) fail("Der Server ist nicht erreichbar."); });
    };
    img.src = `${feed}?t=${Date.now()}`;
    return stop;
  }, [of, asked]); // eslint-disable-line react-hooks/exhaustive-deps
  return { still: still?.of === of ? still : undefined, problem, busy, again: () => setAsked((n) => n + 1) };
}

/* ---------- Bild mit Zonen ---------- */

const REACH = { touch: 22, other: 14 };
const STEP = 0.002, BIG_STEP = 0.02;
const ARROWS: Record<string, P> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const NEUTRAL = { width: 1600, height: 900 };
/** 1 = ganzes Bild im Rahmen. */
const ZOOMS = [1, 1.5, 2, 3, 4, 6, 8];
const MAX_ZOOM = 8;
/** Ab so vielen Pixeln ist es kein Tippen mehr. */
const SLIP = 4;

/** Was Finger oder Maus gerade tun. */
type Gesture =
  /** Ecke ziehen. `from`: Abstand zur Ecke, damit sie beim Anfassen nicht springt. */
  | { kind: "corner"; id: number; at: number; before: P[]; was?: number; points: P[]; start: P; from: P; moved: boolean }
  /** Bild verschieben; ohne Bewegung war es ein Tippen und setzt mit `tap` eine Ecke. */
  | { kind: "pan"; id: number; start: P; last: P; moved: boolean; tap: boolean }
  /** Zwei Finger: `spot` ist die Stelle des Bildes zwischen ihnen. */
  | { kind: "pinch"; spread: number; zoom: number; spot: P };

function Stage({ still, label, describedBy, zones, state, draft, selected, pick, change, full, open }: {
  still?: Still; label: string; describedBy: string; zones: Zone[]; state?: StationState;
  draft?: P[]; selected?: number; pick: (at?: number) => void; change: (points: P[], at?: number) => void; /** mehr Ecken gehen nicht */ full: () => void; open: (z: Zone) => void;
}) {
  const frame = useRef<HTMLDivElement>(null), svg = useRef<SVGSVGElement>(null), handles = useRef<(SVGGElement | null)[]>([]);
  const { width: w, height: h } = still ?? NEUTRAL;
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const [scroll, setScroll] = useState<P>([0, 0]);
  const fit = fitRect({ left: 0, top: 0, ...box }, { width: w, height: h }), wide = fit.width * zoom, high = fit.height * zoom;
  /** Bildschirmpixel je Bildpunkt: Griffe und Schrift bleiben gleich groß. */
  const scale = wide / w || 1;
  useEffect(() => {
    const el = frame.current!;
    const measure = () => { const r = el.getBoundingClientRect(); if (r.width) setBox({ width: r.width, height: r.height }); };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    // Zwei Finger gehören dem Bild, nicht dem Browser; das lässt sich nur hier verhindern, React hört passiv zu.
    const own = (e: TouchEvent) => { if (e.touches.length > 1 && e.cancelable) e.preventDefault(); };
    el.addEventListener("touchstart", own, { passive: false });
    el.addEventListener("touchmove", own, { passive: false });
    return () => { watch.disconnect(); el.removeEventListener("touchstart", own); el.removeEventListener("touchmove", own); };
  }, []);

  /** Diese Stelle des Bildes soll im Rahmen an `at` liegen, sobald die neue Größe gezeichnet ist. */
  const hold = useRef<{ spot: P; at: P }>();
  const settle = () => {
    if (!hold.current) return;
    const { spot, at } = hold.current;
    hold.current = undefined;
    frame.current!.scrollLeft = scrollFor(spot[0], wide, box.width, at[0]);
    frame.current!.scrollTop = scrollFor(spot[1], high, box.height, at[1]);
  };
  useLayoutEffect(settle, [wide, high]); // eslint-disable-line react-hooks/exhaustive-deps
  const zoomTo = (next: number) => {
    const r = svg.current!.getBoundingClientRect(), f = frame.current!.getBoundingClientRect(), middle: P = [f.width / 2, f.height / 2];
    hold.current = { spot: draft?.[selected ?? -1] ?? toRelative({ x: f.left + middle[0], y: f.top + middle[1] }, r), at: middle };
    setZoom(next);
  };

  const gesture = useRef<Gesture>(), fingers = useRef(new Map<number, P>());
  // Tastatur und Knöpfe: Die gewählte Ecke bleibt im Blick. Unter dem Finger darf sich das Bild dagegen nicht bewegen.
  const corner = draft?.[selected ?? -1];
  useLayoutEffect(() => {
    if (!corner || gesture.current) return;
    const el = frame.current!;
    if (wide > box.width) el.scrollLeft = reveal(corner[0] * wide, el.scrollLeft, box.width, 24);
    if (high > box.height) el.scrollTop = reveal(corner[1] * high, el.scrollTop, box.height, 24);
  }, [corner?.[0], corner?.[1], selected]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Ecke, die nach dem Zeichnen den Fokus bekommt; Entf und Pfeiltasten wirken dann auf sie. */
  const wanted = useRef<number>();
  useEffect(() => { if (wanted.current !== undefined) { handles.current[wanted.current]?.focus({ preventScroll: true }); wanted.current = undefined; } });

  const add = (p: P) => {
    if (draft!.length >= MAX_CORNERS) { full(); return undefined; }
    const made = insertAfter(draft!, selected, p);
    wanted.current = made.at;
    change(made.points, made.at);
    return made;
  };
  /** Angefangenes zurücknehmen: Der Browser hat abgebrochen, oder ein zweiter Finger kam dazu. */
  const undo = () => {
    const g = gesture.current;
    gesture.current = undefined;
    if (g?.kind !== "corner") return;
    wanted.current = g.was;
    change(g.before, g.was);
  };
  const between = (): { middle: P; spread: number } => {
    const [a, b] = [...fingers.current.values()] as [P, P];
    return { middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], spread: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])) };
  };
  const down = (e: PointerEvent) => {
    const start: P = [e.clientX, e.clientY], r = svg.current!.getBoundingClientRect();
    // Die Maus ist unten, also ist eine Mausgeste, die noch läuft, übrig geblieben (Loslassen außerhalb des Bildes).
    if (e.pointerType === "mouse" && gesture.current && gesture.current.kind !== "pinch") undo();
    if (e.pointerType === "touch") {
      const before = fingers.current.size;
      fingers.current.set(e.pointerId, start);
      if (pinchPhase(before, fingers.current.size) === "start") {
        undo();
        for (const id of fingers.current.keys()) svg.current!.setPointerCapture(id);
        const { middle, spread } = between();
        gesture.current = { kind: "pinch", spread, zoom, spot: toRelative({ x: middle[0], y: middle[1] }, r) };
      }
      if (fingers.current.size > 1) return;
    }
    if (gesture.current || e.button !== 0) return;
    const pan = (tap: boolean) => { gesture.current = { kind: "pan", id: e.pointerId, start, last: start, moved: false, tap }; };
    if (!draft) { pan(false); return; }
    e.preventDefault();
    const onScreen = draft.map(([x, y]): P => [r.left + x * r.width, r.top + y * r.height]);
    const hit = hitPoint(onScreen, start, e.pointerType === "touch" ? REACH.touch : REACH.other);
    svg.current!.setPointerCapture(e.pointerId);
    const from: P = hit === undefined ? [0, 0] : [onScreen[hit]![0] - start[0], onScreen[hit]![1] - start[1]];
    if (hit !== undefined) {
      gesture.current = { kind: "corner", id: e.pointerId, at: hit, before: draft, was: selected, points: draft, start, from, moved: false };
      handles.current[hit]?.focus({ preventScroll: true });
      pick(hit);
    } else if (e.pointerType !== "touch" || draft.length >= MAX_CORNERS) pan(true); // die Maus setzt erst beim Loslassen, denn Ziehen verschiebt das Bild
    else {
      const made = add(toRelative({ x: start[0], y: start[1] }, r))!;
      gesture.current = { kind: "corner", id: e.pointerId, at: made.at, before: draft, was: selected, points: made.points, start, from, moved: true };
    }
  };
  const move = (e: PointerEvent) => {
    const g = gesture.current, at: P = [e.clientX, e.clientY];
    if (fingers.current.has(e.pointerId)) fingers.current.set(e.pointerId, at);
    if (!g) return;
    if (g.kind !== "pinch" && g.id === e.pointerId && mouseReleased(e)) { undo(); return; }
    if (g.kind === "pinch") {
      if (fingers.current.size !== 2) return;
      const { middle, spread } = between(), f = frame.current!.getBoundingClientRect(), next = Math.min(MAX_ZOOM, Math.max(1, g.zoom * spread / g.spread));
      hold.current = { spot: g.spot, at: [middle[0] - f.left, middle[1] - f.top] };
      if (next === zoom) settle(); else setZoom(next);
      return;
    }
    if (g.id !== e.pointerId || (!g.moved && Math.hypot(at[0] - g.start[0], at[1] - g.start[1]) < SLIP)) return;
    if (g.kind === "pan") {
      if (!g.moved) svg.current!.setPointerCapture(e.pointerId); // danach gilt das Loslassen nicht mehr als Klick auf eine Zone
      g.moved = true;
      frame.current!.scrollLeft -= at[0] - g.last[0];
      frame.current!.scrollTop -= at[1] - g.last[1];
      g.last = at;
      return;
    }
    g.moved = true;
    g.points = g.points.map((p, i) => (i === g.at ? toRelative({ x: at[0] + g.from[0], y: at[1] + g.from[1] }, svg.current!.getBoundingClientRect()) : p));
    change(g.points, g.at);
  };
  const end = (e: PointerEvent, how: "up" | "cancel" | "lost") => {
    const before = fingers.current.size;
    fingers.current.delete(e.pointerId);
    const g = gesture.current;
    if (!g) return;
    if (g.kind === "pinch") {
      const phase = pinchPhase(before, fingers.current.size);
      if (phase === "end") gesture.current = undefined;
      else if (phase === "start") { // aus drei wurden zwei: neu ansetzen, sonst springt das Bild
        const { middle, spread } = between();
        gesture.current = { kind: "pinch", spread, zoom, spot: toRelative({ x: middle[0], y: middle[1] }, svg.current!.getBoundingClientRect()) };
      }
      return;
    }
    if (g.id !== e.pointerId) return;
    if (how === "cancel") { undo(); return; }
    gesture.current = undefined;
    if (how === "up" && g.kind === "pan" && g.tap && !g.moved && draft) add(toRelative({ x: g.start[0], y: g.start[1] }, svg.current!.getBoundingClientRect()));
  };
  const key = (e: KeyboardEvent, i: number) => {
    const arrow = ARROWS[e.key];
    if (arrow) {
      const step = e.shiftKey ? BIG_STEP : STEP;
      change(draft!.map((p, n): P => (n === i ? [part(p[0] + arrow[0] * step), part(p[1] + arrow[1] * step)] : p)), i);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      const at = Math.max(0, i - 1);
      wanted.current = at;
      change(draft!.filter((_, n) => n !== i), draft!.length > 1 ? at : undefined);
    } else return;
    e.preventDefault();
  };

  const px = (n: number) => n / scale;
  const outline = (p: P[]) => p.map(([x, y]) => `${x * w},${y * h}`).join(" ");
  const next = draft && selected !== undefined && draft.length > 1 ? [draft[selected]!, draft[(selected + 1) % draft.length]!] : undefined;
  /** Sichtbarer Teil einer Zone je Richtung, in Bildschirmpixeln: Dort steht ihr Name, auch wenn sie weit hinausragt. */
  const seen = (values: number[], size: number, from: number, length: number): P => [Math.max(from, Math.min(...values) * size), Math.min(from + length, Math.max(...values) * size)];
  return (
    <>
      <ZoomBar steps={ZOOMS} shown={zoom} set={zoomTo} fit={() => setZoom(1)} fitting={zoom === 1} what="Bild" />
      <div ref={frame} className={`zone-frame${draft ? " editing" : ""}${zoom > 1 ? " zoomed" : ""}`} style={{ aspectRatio: `${w} / ${h}` }} onScroll={(e) => setScroll([e.currentTarget.scrollLeft, e.currentTarget.scrollTop])}>
        <svg ref={svg} className="zone-stage" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ width: wide, height: high }}
          role="group" aria-label={label} aria-describedby={describedBy}
          onPointerDown={down} onPointerMove={move} onPointerUp={(e) => end(e, "up")} onPointerCancel={(e) => end(e, "cancel")}
          onLostPointerCapture={(e) => { if (e.target === svg.current) end(e, "lost"); }}>
          {still && <image href={still.src} width={w} height={h} />}
          {zones.map((z) => {
            const live = state?.cameraZones?.find((x) => x.id === z.id), word = zoneWord(live);
            const [left, right] = seen(z.polygon.map((p) => p[0]), wide, scroll[0], box.width), [top, bottom] = seen(z.polygon.map((p) => p[1]), high, scroll[1], box.height);
            const text = right <= left || bottom <= top ? "" : draft ? zoneLabel(z.name, word, right - left, bottom - top) : `${z.name}: ${word}`;
            const half = Math.min(box.width / 2, text.length * 4 + 6), x = Math.min(scroll[0] + box.width - half, Math.max(scroll[0] + half, (left + right) / 2));
            return (
              <g key={z.id} className={`zone ${zoneClass(live)}`} onClick={draft ? undefined : () => open(z)}>
                <polygon points={outline(z.polygon)} />
                {text && <text x={px(x)} y={px((top + bottom) / 2 + 5)} style={{ fontSize: px(14), strokeWidth: px(4) }}>{text}</text>}
              </g>
            );
          })}
          {draft && (
            <g className={`zone-draft${draft.length > 2 && shapeProblem(draft) ? " bad" : ""}`}>
              <polygon points={outline(draft)} />
              {next && <polyline className="next" points={outline(next)} />}
              {draft.map(([x, y], i) => (
                <g key={i} ref={(el) => { handles.current[i] = el; }} className={`corner${selected === i ? " selected" : ""}`} tabIndex={0} role="button" aria-pressed={selected === i}
                  aria-label={`Ecke ${i + 1} von ${draft.length}, ${Math.round(x * 100)} % von links, ${Math.round(y * 100)} % von oben`}
                  onFocus={() => pick(i)} onKeyDown={(e) => key(e, i)}>
                  <circle className="reach" cx={x * w} cy={y * h} r={px(REACH.touch)} />
                  <circle className="dot" cx={x * w} cy={y * h} r={px(selected === i ? 9 : 6)} />
                </g>
              ))}
            </g>
          )}
        </svg>
      </div>
    </>
  );
}

/* ---------- Seite ---------- */

/** Verwaltung → Kamerazonen. */
export function ZonesPage({ state, run, toPage }: { state?: StationState; run: Run; toPage: (page: "cameras" | "layout" | "mqtt") => void }) {
  const { cameras, loaded, error: cameraError, reload: reloadCameras } = useCameras();
  const { zones, error: zoneError, reload: reloadZones } = useZones(state);
  const error = zoneError ?? cameraError;
  const reload = () => Promise.all([reloadZones(), reloadCameras()]);
  const [chosen, setChosen] = useState<string>();
  /** `base`: Stand beim Öffnen. */
  const [edit, setEdit] = useState<{ draft: Draft; base: Draft }>();
  const camera = cameras.find((c) => c.id === (edit?.draft.cameraId ?? chosen)) ?? (edit ? undefined : cameras.find((c) => c.kind !== "iframe") ?? cameras[0]);
  const { still, problem, busy: loading, again } = useStill(camera);
  const [selected, setSelected] = useState<number>();
  const [refused, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const hint = useId(), modeId = useId();
  const board = useRef<HTMLDivElement>(null), title = useRef<HTMLHeadingElement>(null), list = useRef<HTMLHeadingElement>(null);
  const draft = edit?.draft, dirty = !!edit && !sameZone(edit.draft, edit.base);
  useUnsaved(dirty);

  const patch = (p: Partial<Draft>) => setEdit((e) => e && { ...e, draft: { ...e.draft, ...p } });
  const change = (polygon: P[], at?: number) => { patch({ polygon }); setSelected(at); setFull(false); };
  /** Offenes verwerfen? Fragt nur, wenn es etwas zu verlieren gibt. */
  const mayDrop = async () => !dirty || await agreed(`Änderungen an „${draft?.name || "Neue Zone"}“ verwerfen?`);
  const begin = async (next: Draft) => {
    if (busy || (next.id && next.id === draft?.id) || !await mayDrop()) return;
    setChosen(next.cameraId);
    setEdit({ draft: next, base: next });
    setSelected(undefined);
    setNotice(undefined);
    requestAnimationFrame(() => { title.current?.focus({ preventScroll: true }); board.current?.scrollIntoView({ block: "nearest" }); });
  };
  const close = (text?: string) => { setEdit(undefined); setSelected(undefined); setNotice(text); requestAnimationFrame(() => list.current?.focus()); };
  const create = () => {
    let n = 1;
    while (zones?.some((z) => z.name === `Zone ${n}`)) n++;
    void begin({ name: `Zone ${n}`, cameraId: camera!.id, mode: "occupancy", polygon: [] });
  };
  const act = async (p: () => Promise<unknown>) => { setBusy(true); try { await run(p()); } finally { setBusy(false); } };
  const save = () => act(async () => {
    const { draft: sent, base } = edit!;
    const now = sent.id ? (await api<Zone[]>("GET", "/api/zones")).find((z) => z.id === sent.id) : undefined;
    if (sent.id && !now && !await agreed(`„${base.name}“ wurde inzwischen auf einem anderen Gerät gelöscht. Neu anlegen?`)) return;
    if (now && !sameZone(now, base) && !await agreed(`„${base.name}“ wurde inzwischen auf einem anderen Gerät geändert. Mit deinem Stand überschreiben?`)) return;
    let saved: Zone;
    try { saved = await (now ? api<Zone>("PUT", `/api/zones/${now.id}`, sent) : api<Zone>("POST", "/api/zones", sent)); }
    catch (e) { void reload(); throw e; } // vielleicht gibt es die Kamera nicht mehr
    await reload();
    if (latest.current?.draft === sent) close(`„${saved.name}“ ist gespeichert.`);
    else setEdit((e) => e && { draft: { ...e.draft, id: saved.id }, base: saved }); // inzwischen weitergezeichnet
  });
  const latest = useRef(edit);
  latest.current = edit;
  const remove = async () => {
    const { id, name } = edit!.base;
    if (busy || !await agreed(`Zone „${name}“ löschen?`)) return;
    await act(() => api("DELETE", `/api/zones/${id}`).then(async () => { await reload(); close(`„${name}“ ist gelöscht.`); }));
  };

  const intro = (
    <>
      <p className="hint">Zeichne im Bild einer Kamera ein, wo ein Gleis liegt. Eine Kamera-Software meldet dann, ob dort ein Zug steht. Im Gleisbild wählst du die Zone als Melder.</p>
      <p className="hint warn">Beta: Bisher ist das nur mit einer nachgespielten Kamera geprüft. Verlass dich beim automatischen Fahren nicht allein auf die Kamera.</p>
    </>
  );
  if (error && (!zones || !loaded)) return <section>{intro}<LoadFailed what="Die Zonen" reason={error} retry={() => void reload()} /></section>;
  if (!zones || !loaded) return <section>{intro}<p className="hint" role="status">Lade …</p></section>;
  if (!camera && !draft) return (
    <section>
      {intro}
      <div className="panel">
        <p>Für Zonen brauchst du zuerst eine Kamera.</p>
        <div className="row"><button type="button" className="active" onClick={() => toPage("cameras")}>Kameras einrichten</button></div>
      </div>
    </section>
  );

  const stale = edit && staleNote(zones, edit.base);
  const web = camera?.kind === "iframe", corners = draft?.polygon ?? [];
  const nameMissing = !!draft && !draft.name.trim(), shape = draft && shapeProblem(corners), full = refused && corners.length >= MAX_CORNERS;
  const groups = [...cameras, ...[...new Set(zones.map((z) => z.cameraId))].filter((id) => !cameras.some((c) => c.id === id)).map((id) => ({ id, name: "Kamera gibt es nicht mehr" }))]
    .map((c) => ({ ...c, zones: zones.filter((z) => z.cameraId === c.id) })).filter((c) => c.zones.length > 0);
  const addCorner = () => {
    if (corners.length >= MAX_CORNERS) { setFull(true); return; }
    const a = corners[selected ?? corners.length - 1], b = corners[((selected ?? corners.length - 1) + 1) % corners.length];
    const p: P = corners.length < 3 ? ([[0.4, 0.4], [0.6, 0.4], [0.6, 0.6]] as P[])[corners.length]! : [part((a![0] + b![0]) / 2), part((a![1] + b![1]) / 2)];
    const made = insertAfter(corners, corners.length < 3 ? undefined : selected, p);
    change(made.points, made.at);
  };
  const dropCorner = () => selected !== undefined && change(corners.filter((_, i) => i !== selected), corners.length > 1 ? Math.max(0, selected - 1) : undefined);

  return (
    <section>
      {intro}
      {error && <div className="row" role="alert"><span className="hint warn">Die Liste ist nicht aktuell: {error}</span><button type="button" onClick={() => void reload()}>Erneut laden</button></div>}
      <div className="editor">
        <div className="panel zone-board" ref={board}>
          <div className="head">
            <h2>{camera?.name ?? "Kamera fehlt"}</h2>
            {(cameras.length > 1 || (!camera && cameras.length > 0)) && (
              <select aria-label="Kamera" value={camera?.id ?? ""} onChange={(e) => { const id = e.target.value; void mayDrop().then((yes) => { if (yes) { setEdit(undefined); setSelected(undefined); setNotice(undefined); setChosen(id); } }); }}>
                {!camera && <option value="" disabled>Kamera fehlt</option>}
                {cameras.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
            {camera && !web && <button type="button" {...waiting(loading)} onClick={() => { if (!loading) again(); }}>Neues Bild</button>}
          </div>
          {!camera ? <p className="hint warn" role="alert">Die Kamera dieser Zone gibt es nicht mehr. Die Zone lässt sich deshalb nicht speichern. Zeichne sie im Bild einer anderen Kamera neu.</p> : web ? (
            <>
              <p>Diese Kamera ist als Webseite eingebunden. Von ihr gibt es kein Einzelbild, in dem du zeichnen könntest. Stell sie auf Live-Video (MJPEG) oder Standbild um.</p>
              <div className="row"><button type="button" onClick={() => toPage("cameras")}>Kameras einrichten</button></div>
            </>
          ) : (
            <>
              <Stage key={camera.id} still={still} label={`Bild der Kamera ${camera.name}`} describedBy={hint} state={state}
                zones={zones.filter((z) => z.cameraId === camera.id && z.id !== draft?.id)} draft={draft && corners} selected={selected}
                pick={setSelected} change={change} full={() => setFull(true)} open={(z) => void begin(z)} />
              <p className={`hint${problem ? " warn" : ""}`} role="status">
                {loading ? "Bild wird geladen …" : problem ? `${still ? "Kein neues Bild" : "Kein Bild"}: ${problem.replace(/[.]?$/, ".")}${still ? "" : " Zonen kannst du trotzdem ansehen und ändern."}` : still && `Standbild vom ${dateTime(still.at)}. Es läuft nicht mit.`}
              </p>
              {draft ? (
                <>
                  <div className="row zone-corners">
                    <button type="button" {...waiting(corners.length >= MAX_CORNERS)} onClick={addCorner}>Ecke einfügen</button>
                    <button type="button" {...waiting(selected === undefined)} onClick={dropCorner}>Ecke löschen</button>
                    <span className="hint">{corners.length} von höchstens {MAX_CORNERS} Ecken</span>
                  </div>
                  <p className={`hint${full || (corners.length > 2 && shape) ? " warn" : ""}`} role="status">{full ? `Mehr als ${MAX_CORNERS} Ecken gehen nicht. Lösche zuerst eine.` : shape ?? "Der Umriss passt."}</p>
                  <p className="hint" id={hint}>Tippe ins Bild, um eine Ecke nach der gewählten zu setzen. Ziehe eine Ecke, um sie zu verschieben. Vergrößert verschiebst du das Bild mit der Maus oder mit zwei Fingern. Mit der Tastatur: Tab wählt eine Ecke, Pfeiltasten verschieben sie (mit Umschalt weiter), Entf löscht sie.</p>
                </>
              ) : <p className="hint" id={hint}>{zones.some((z) => z.cameraId === camera.id) ? "Tippe auf eine Zone, um sie zu ändern." : "In diesem Bild gibt es noch keine Zone."}</p>}
            </>
          )}
        </div>

        <div className="inspector">
          {draft && (
            <form className="panel" onSubmit={(e) => { e.preventDefault(); if (!busy && dirty && !shape && !nameMissing) void save(); }}>
              <h2 ref={title} tabIndex={-1}>{draft.id ? "Zone ändern" : "Neue Zone"}{dirty ? " *" : ""}</h2>
              <div className="form"><label>Name <input value={draft.name} maxLength={40} autoComplete="off" placeholder="z. B. Gleis 1" onChange={(e) => patch({ name: e.target.value })} /></label></div>
              <h3 id={modeId}>Was meldet die Zone?</h3>
              <div className="row tight" role="group" aria-labelledby={modeId}>
                {MODES.map(([id, label]) => <button key={id} type="button" className={draft.mode === id ? "active" : ""} aria-pressed={draft.mode === id} onClick={() => patch({ mode: id })}>{label}</button>)}
              </div>
              <p className="hint">{MODES.find(([id]) => id === draft.mode)![2]}</p>
              {nameMissing && <p className="hint warn">Gib der Zone einen Namen.</p>}
              {stale && <p className="hint warn" role="status">{stale}</p>}
              <div className="row tight">
                <button type="submit" className="cta" disabled={!dirty || !!shape || nameMissing} {...waiting(busy)}>Speichern</button>
                <button type="button" {...waiting(busy)} onClick={() => { if (!busy) void mayDrop().then((yes) => { if (yes) close(); }); }}>{dirty ? "Verwerfen" : "Schließen"}</button>
                {draft.id && <button type="button" className="danger" {...waiting(busy)} onClick={() => void remove()}>Löschen</button>}
              </div>
            </form>
          )}
          <div className="panel">
            <h2 ref={list} tabIndex={-1}>Zonen</h2>
            <p className="hint" role="status">{notice}</p>
            {zones.length === 0 && <p className="hint">Noch keine Zone.</p>}
            {groups.map((c) => {
              const note = cameraNote(c.id, state?.visionSources);
              return (
                <div key={c.id}>
                  <h3>{c.name}</h3>
                  {note && <p className="hint warn">{note}</p>}
                  <ul className="loco-list">
                    {c.zones.map((z) => {
                      const live = state?.cameraZones?.find((x) => x.id === z.id), fields = fieldsOf(state?.layout, z.id);
                      return (
                        <li key={z.id}>
                          <button type="button" className={`loco-item${draft?.id === z.id ? " active" : ""}`} aria-pressed={draft?.id === z.id} onClick={() => void begin(z)}>
                            <span className="meta">
                              <strong>{z.name}</strong>
                              {z.mode === "identity" && <small>Nur Lok erkennen</small>}
                              {!!live?.locos.length && <small>{locoNames(live.locos, state?.garage ?? [])}</small>}
                              <small>{fields.length ? `Im Gleisbild: ${short(fields)}` : "Noch nicht im Gleisbild"}</small>
                            </span>
                          </button>
                          <span className={`cell ${zoneClass(live)}`}>{zoneWord(live)}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
            <div className="row tight">
              {camera && !web && <button type="button" {...waiting(busy)} onClick={create}>+ Neue Zone</button>}
              {zones.length > 0 && <button type="button" onClick={() => toPage("layout")}>Zum Gleisbild</button>}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------- Gleisbild: Zone als Melder ---------- */

/** Auswahl der Zone für ein Feld im Gleisbild-Editor. `zone` leer: noch keine gewählt. */
export function ZonePicker({ zone, tile, layout, state, set, toZones }: { zone: string; tile: Tile; layout: Layout; state: StationState; set: (zone: string) => void; toZones?: () => void }) {
  const { cameras, loaded } = useCameras();
  const { zones, error, reload } = useZones(state);
  if (!zones) return error ? <LoadFailed what="Die Zonen" reason={error} retry={() => void reload()} /> : <p className="hint" role="status">Zonen werden geladen …</p>;
  const current = zones.find((z) => z.id === zone), gone = zone !== "" && !current, others = zone ? fieldsOf(layout, zone, tile.id) : [];
  const live = state.cameraZones?.find((z) => z.id === zone);
  const toPage = toZones && <button type="button" onClick={toZones}>Zu den Kamerazonen</button>;
  if (!zones.length && !gone) return <div><p className="hint warn">Es gibt noch keine Zone. Zeichne zuerst eine im Bild einer Kamera.</p>{toPage}</div>;
  return (
    <>
      <label>Zone
        <select value={zone} onChange={(e) => set(e.target.value)}>
          {zone === "" && <option value="" disabled>Zone wählen …</option>}
          {gone && <option value={zone}>Zone gibt es nicht mehr</option>}
          {zoneChoices(zones, loaded ? cameras : undefined).map((z) => <option key={z.id} value={z.id}>{z.label}</option>)}
        </select>
      </label>
      {gone && <div><p className="hint warn">Die Zone gibt es nicht mehr. Das Feld bleibt unbekannt, bis du eine andere wählst.</p>{!zones.length && toPage}</div>}
      {current && <p className="hint">Meldet jetzt: <span className={`cell ${zoneClass(live)}`}>{zoneWord(live)}</span></p>}
      {current?.mode === "identity" && <p className="hint">Diese Zone erkennt nur die Lok. Belegt und frei muss ein anderer Melder im selben Block melden.</p>}
      {others.length > 0 && <p className="hint">Die Zone ist auch hier eingetragen: {short(others)}. Alle diese Felder melden dann dasselbe.</p>}
    </>
  );
}

/* ---------- Diagnose → Melder ---------- */

export function VisionStatus({ state }: { state: StationState }) {
  const { cameras, loaded, error: cameraError, reload: reloadCameras } = useCameras();
  const { zones, error: zoneError, reload: reloadZones } = useZones(state);
  const error = zoneError ?? cameraError, reload = () => Promise.all([reloadZones(), reloadCameras()]);
  const cameraName = (id: string) => cameras.find((c) => c.id === id)?.name ?? (loaded ? `unbekannte Kamera ${id}` : "Kamera");
  const sources = state.visionSources ?? [];
  return (
    <>
      <h2>Kamera-Software</h2>
      {sources.length === 0 ? <p>Noch keine Kamera-Software hat sich gemeldet.</p> : (
        <ul className="account-list">
          {sources.map((s) => (
            <li className="account-card" key={s.name}>
              <div className="row tight"><strong>{s.name}</strong><span className={`pill ${s.online ? "on" : "off"}`}>{s.online ? "Verbunden" : "Nicht verbunden"}</span></div>
              {s.software && <span className="hint">{s.software}</span>}
              {s.cameras.map((c) => <span key={c.id} className={`hint${s.online && !c.ok ? " warn" : ""}`}>{cameraName(c.id)}: {!s.online ? "keine Meldung" : c.ok ? "Bild in Ordnung" : `kein brauchbares Bild${c.reason ? ` (${c.reason})` : ""}`}</span>)}
              {s.problem && <span className="hint warn">{s.problem}</span>}
              {(!s.online || s.problem) && s.lastReportAt !== undefined && <span className="hint">Letzte gültige Meldung: {dateTime(s.lastReportAt)}</span>}
            </li>
          ))}
        </ul>
      )}
      <h2>Kamerazonen</h2>
      {!zones || !loaded ? error ? <LoadFailed what="Die Zonen" reason={error} retry={() => void reload()} /> : <p role="status">Lade …</p> : zones.length === 0 ? <p>Noch keine Zone gezeichnet.</p> : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Kamerazonen">
          <table className="grid">
            <thead><tr><th>Zone</th><th>Zustand</th><th>Lok</th><th>Kamera</th></tr></thead>
            <tbody>
              {zones.map((z) => {
                const live = state.cameraZones?.find((x) => x.id === z.id);
                return (
                  <tr key={z.id}>
                    <td>{z.name}{z.mode === "identity" && <><br /><small className="muted">Nur Lok erkennen</small></>}</td>
                    <td><span className={`cell ${zoneClass(live)}`}>{zoneWord(live)}</span></td>
                    <td>{locoNames(live?.locos ?? [], state.garage) || "–"}</td>
                    <td>{cameraName(z.cameraId)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
