import { useEffect, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type SyntheticEvent } from "react";
import { Glide } from "./glide";
import { dragStarts, dragValue } from "./slider-drag";

/** So lange bleibt der Griff nach dem Loslassen stehen, bis der Server den Wert bestätigt; sonst zuckt er kurz zum alten zurück. */
const CONFIRM_MS = 500;

const still = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * Schieberegler ohne Stufen: Der Griff folgt dem Finger genau und gleitet zu Werten, die von außen kommen. Gemeldet werden nur ganze Zahlen.
 * Mit `actual` zeigt das Leuchtband gelb den Ist-Wert und blau den Weg zum Ziel. Bewegt wird direkt am Element, ohne React bei jedem Bild.
 */
export function SmoothSlider({ label, min, max, value, actual, valueText, use, dragOnly, onSlide, onRelease }: {
  label: string; min: number; max: number; value: number; actual?: number; valueText?: string; /** Kennung für die Nutzungszählung (usage.ts) */ use?: string;
  /** Mit dem Finger zählt nur waagerechtes Ziehen, nicht Antippen oder Rollen (slider-drag.ts). */ dragOnly?: boolean;
  onSlide: (value: number) => void;
  onRelease?: (event: SyntheticEvent<HTMLInputElement>) => void;
}) {
  const el = useRef<HTMLInputElement>(null);
  const part = (v: number) => (v - min) / (max - min);
  const first = useRef({ value, style: { "--lo": part(Math.min(value, actual ?? value)), "--hi": part(Math.max(value, actual ?? value)) } as CSSProperties }).current;
  const thumb = useRef<Glide>(undefined);
  thumb.current ??= new Glide(value);
  const bar = useRef<Glide>(undefined);
  bar.current ??= new Glide(actual ?? value);
  /** Zuletzt vom Bediener gestellter Wert, solange er den Regler benutzt */
  const own = useRef<number>();
  /** Der Finger (oder die Maus) führt den Griff: nicht dazwischenfunken. */
  const finger = useRef(false);
  /** Finger auf dem Regler (nur `dragOnly`): der Browser setzt den Wert dann selbst, das wird zurückgenommen. */
  const touch = useRef<{ id: number; x: number; y: number; from: number; dragging: boolean }>();
  const touchedUntil = useRef(0);
  const released = useRef({ value: 0, until: 0 });
  const frame = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const paint = () => {
    cancelAnimationFrame(frame.current);
    const input = el.current;
    if (!input) return;
    const now = performance.now();
    const at = thumb.current!.at(now);
    const is = actualRef.current === undefined ? at : bar.current!.at(now);
    if (!finger.current || touch.current) input.value = String(at);
    input.style.setProperty("--lo", String(part(Math.min(at, is))));
    input.style.setProperty("--hi", String(part(Math.max(at, is))));
    if (!thumb.current!.done(now) || !bar.current!.done(now)) frame.current = requestAnimationFrame(paint);
  };
  const actualRef = useRef(actual);
  actualRef.current = actual;
  const valueRef = useRef(value);
  valueRef.current = value;

  const move = (g: Glide, to: number) => { if (still()) g.set(to); else g.aim(to, performance.now()); };
  const follow = () => {
    const v = valueRef.current;
    if (actualRef.current !== undefined) move(bar.current!, actualRef.current);
    // Anderer Wert als der eigene, obwohl der Finger noch liegt: Stopp gedrückt oder Verbindung weg, der echte Wert gilt
    if (finger.current && v !== own.current) { finger.current = false; touch.current = undefined; }
    clearTimeout(timer.current);
    if (!finger.current) {
      const wait = v === released.current.value ? 0 : released.current.until - performance.now();
      if (wait > 0) timer.current = setTimeout(follow, wait);
      else { released.current.until = 0; move(thumb.current!, v); }
    }
    paint();
  };
  useLayoutEffect(follow, [value, actual]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { cancelAnimationFrame(frame.current); clearTimeout(timer.current); }, []);

  const tell = (v: number) => {
    released.current.until = 0;
    if (v === own.current) return;
    own.current = v;
    onSlide(v);
  };
  const release = (event: SyntheticEvent<HTMLInputElement>) => {
    if (own.current !== undefined) {
      // nur wenn der eigene Wert noch gilt, nicht nach Stopp bei gehaltenem Regler
      if (valueRef.current === own.current) released.current = { value: own.current, until: performance.now() + CONFIRM_MS };
      own.current = undefined;
      finger.current = false;
      move(thumb.current!, valueRef.current); // auf die ganze Zahl einrasten
      paint();
    }
    onRelease?.(event);
  };
  const touchDown = (event: PointerEvent<HTMLInputElement>) => {
    if (!dragOnly || event.pointerType !== "touch" || touch.current) return;
    touch.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: valueRef.current, dragging: false };
    touchedUntil.current = Infinity;
  };
  const touchMove = (event: PointerEvent<HTMLInputElement>) => {
    const t = touch.current;
    if (!t || t.id !== event.pointerId) return;
    if (!t.dragging) {
      if (!dragStarts(event.clientX - t.x, event.clientY - t.y)) return;
      Object.assign(t, { dragging: true, x: event.clientX, from: valueRef.current }); // ab hier, ohne Ruck
    }
    const at = dragValue(t.from, event.clientX - t.x, event.currentTarget.clientWidth, min, max);
    finger.current = true;
    thumb.current!.set(at);
    tell(Math.round(at));
    paint();
  };
  const touchEnd = (event: PointerEvent<HTMLInputElement>) => {
    if (event.pointerType !== "touch" || !dragOnly) return;
    if (touch.current && touch.current.id !== event.pointerId) return;
    touch.current = undefined;
    touchedUntil.current = performance.now() + 700; // so lange kann der Browser den Tipp noch als Mausklick nachreichen
  };
  /** Ohne Stufen hätte die Tastatur krumme Schritte. */
  const key = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10, Home: -Infinity, End: Infinity }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    finger.current = false;
    tell(Math.max(min, Math.min(max, valueRef.current + step)));
  };

  return (
    <input
      ref={el} className={`slider${dragOnly ? " drag-only" : ""}`} type="range" min={min} max={max} step="any" defaultValue={first.value} style={first.style}
      data-use={use} aria-label={label} aria-valuetext={valueText ?? String(value)}
      onChange={(event) => {
        if (performance.now() < touchedUntil.current) { event.target.value = String(thumb.current!.at(performance.now())); return; }
        const at = Number(event.target.value);
        finger.current = true;
        thumb.current!.set(at);
        tell(Math.round(at));
        paint();
      }}
      onKeyDown={key}
      onPointerDown={touchDown}
      onPointerMove={touchMove}
      onPointerUp={(event) => { touchEnd(event); release(event); }}
      onPointerCancel={(event) => { touchEnd(event); release(event); }}
      onLostPointerCapture={(event) => { touchEnd(event); release(event); }}
      onKeyUp={release}
      onBlur={release}
    />
  );
}
