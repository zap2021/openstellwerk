import { useEffect } from "react";
import { parseRoute } from "./route";

/*
 * Zählt, welche Bedienelemente benutzt werden (Verwaltung → Diagnose → Nutzung, ab Werk aus). Gezählt wird nur, was ein festes
 * `data-use` trägt; Namen, Eingaben und Adressen verlassen die Seite nicht. `data-use-id` dient nur dem Vergleich im Browser.
 */

export type Device = "handy" | "tablet" | "pc";
export interface UsageItem { view: string; key: string; n: number; scrolled: number; slips: number }
interface Use { id?: string; /** Reglersprung in Fahrstufen */ jump?: number; scrolled?: boolean }

const STOPS = ["stopp", "lok-nothalt", "nothalt"];
const JUMP = 30;
const isPage = (key: string) => key.startsWith("seite-") || key.startsWith("teil-");

/** War `was` angesichts von `next` kurz danach vermutlich ein Fehlgriff? */
function slipped(was: Use & { key: string }, next: Use & { key: string }): boolean {
  if (was.key === "regler") return (was.jump ?? 0) >= JUMP && STOPS.includes(next.key);
  if (was.key === "weiche") return next.key === "weiche" && was.id !== undefined && was.id === next.id;
  if (was.key === "richtung" || was.key === "lok-wahl") return next.key === was.key && was.id !== next.id;
  return isPage(was.key) && isPage(next.key) && was.key !== next.key;
}
const SLIP_MS = 3000;

export class UsageCounter {
  private items = new Map<string, UsageItem>();
  private last?: Use & { view: string; key: string; at: number };

  private item(view: string, key: string) {
    const id = `${view}/${key}`;
    let i = this.items.get(id);
    if (!i) this.items.set(id, (i = { view, key, n: 0, scrolled: 0, slips: 0 }));
    return i;
  }

  use(view: string, key: string, use: Use, now: number) {
    const was = this.last;
    if (was && now - was.at <= SLIP_MS && slipped(was, { ...use, key })) {
      const i = this.items.get(`${was.view}/${was.key}`); // schon gesendet: dann fehlt dieser eine
      if (i) i.slips++;
    }
    const i = this.item(view, key);
    i.n++;
    if (use.scrolled) i.scrolled++;
    this.last = { ...use, view, key, at: now };
  }

  take(): UsageItem[] { const all = [...this.items.values()]; this.items.clear(); return all; }
  putBack(items: UsageItem[]) {
    for (const b of items) { const i = this.item(b.view, b.key); i.n += b.n; i.scrolled += b.scrolled; i.slips += b.slips; }
  }
}

export const deviceOf = (touch: boolean, width: number, height: number): Device => (!touch ? "pc" : Math.min(width, height) < 600 ? "handy" : "tablet");

export function viewOf(hash: string): string {
  const r = parseRoute(hash);
  return r.area === "operate" ? r.page ?? "drive" : r.area === "admin" ? "verwaltung" : r.area === "profile" ? "profil" : "anzeige";
}

const SEND_MS = 60_000, SCROLL_PX = 100;

/** Hört nur mit und fasst nichts an: Ein Fehler hier darf das Bedienen nie stören. */
export function startUsage(): () => void {
  const counter = new UsageCounter();
  const quiet = <E extends Event>(f: (e: E) => void) => (e: Event) => { try { f(e as E); } catch { /* nur Statistik */ } };
  let from = window.scrollY;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const rest = () => { clearTimeout(settle); from = window.scrollY; settle = setTimeout(() => { from = window.scrollY; }, 400); }; // die Seite springt nach manchen Tipps selbst

  const count = (el: Element | null, jump?: number) => {
    const marked = el?.closest<HTMLElement | SVGElement>("[data-use]");
    const key = marked?.dataset.use;
    if (!marked || !key) return;
    if (isPage(key) && (marked.getAttribute("aria-current") === "page" || marked.getAttribute("aria-pressed") === "true")) return; // schon dort
    counter.use(viewOf(window.location.hash), key, { id: marked.dataset.useId, jump, scrolled: key !== "nothalt" && Math.abs(window.scrollY - from) > SCROLL_PX }, performance.now());
    rest();
  };
  const control = (e: Event) => (e.target instanceof Element ? e.target.closest("button, a, summary, select, input, [role=button]") : null);
  const isRange = (el: Element | null): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === "range";

  let grip: { el: HTMLInputElement; value: number } | undefined;
  const click = quiet((e) => { const el = control(e); if (!isRange(el)) count(el); });
  const down = quiet((e) => { const el = control(e); grip = isRange(el) ? { el, value: Number(el.value) } : undefined; });
  const up = quiet(() => { const g = grip; grip = undefined; if (g && Math.round(Number(g.el.value)) !== Math.round(g.value)) count(g.el, Number(g.el.value) - g.value); }); // nur berührt oder gerollt: nicht benutzt
  const key = quiet<KeyboardEvent>((e) => {
    if (e.repeat) return;
    const el = control(e);
    if (isRange(el) ? /^(Arrow|Page|Home|End)/.test(e.key) : el instanceof SVGElement && (e.key === "Enter" || e.key === " ")) count(el);
  });

  const send = () => {
    const items = counter.take();
    if (!items.length) return;
    const device = deviceOf(window.matchMedia?.("(pointer: coarse)").matches ?? false, window.screen.width, window.screen.height);
    fetch("/api/usage", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ device, items }) })
      .then((r) => { if (r.status >= 500) counter.putBack(items); }, () => counter.putBack(items));
  };
  const hidden = () => { if (document.visibilityState === "hidden") send(); };
  const timer = setInterval(send, SEND_MS);
  const listen = [["click", click], ["pointerdown", down], ["pointerup", up], ["pointercancel", up], ["keydown", key]] as const;
  for (const [type, f] of listen) document.addEventListener(type, f, { capture: true, passive: true });
  document.addEventListener("visibilitychange", hidden);
  window.addEventListener("hashchange", rest);
  return () => {
    clearInterval(timer); clearTimeout(settle);
    for (const [type, f] of listen) document.removeEventListener(type, f, { capture: true });
    document.removeEventListener("visibilitychange", hidden);
    window.removeEventListener("hashchange", rest);
    send();
  };
}

export function useUsage(on: boolean) { useEffect(() => (on ? startUsage() : undefined), [on]); }

/* ---------- Auswertung ---------- */

export type UsageDays = Record<string, Record<string, [n: number, scrolled: number, slips: number]>>;
/** Rangfolge der Bedienelemente: 1 Fahren, 2 Stellwerk, 3 Übriges */
export type Group = 1 | 2 | 3;
export const GROUPS: Record<Group, string> = { 1: "Fahren", 2: "Stellwerk", 3: "Übriges" };

const LABELS: Record<string, [string, Group]> = {
  "lok-wahl": ["Lok wählen", 1], regler: ["Fahrregler", 1], stufen: ["Tasten −10 bis +10", 1], richtung: ["Richtung", 1], stopp: ["Stopp", 1], "lok-nothalt": ["Lok-Nothalt", 1],
  nothalt: ["Nothalt", 1], "lok-adresse": ["Adresse eingeben", 1], "lok-entfernen": ["Lok entfernen", 1], "lok-fahren": ["Lok: Fahren", 1], "lok-automatik": ["Lok: Automatik", 1], "lok-einstellungen": ["Lok: Einstellungen", 1],
  "seite-drive": ["Register Fahren", 1], "teil-lok": ["Umschalter Lok", 1],
  weiche: ["Weiche im Gleisbild", 2], signal: ["Signal im Gleisbild", 2], fahrstrasse: ["Fahrstraße einstellen", 2], "fahrstrasse-aufloesen": ["Fahrstraße auflösen", 2], notaufloesung: ["Notauflösung", 2], "von-nach": ["Von – Nach öffnen", 2], "von-nach-auswahl": ["Von – Nach: Auswahl", 2], "von-nach-stellen": ["Von – Nach: Stellen", 2], "von-nach-aufheben": ["Von – Nach: Aufheben", 2],
  "stoerung-quittieren": ["Störung quittieren", 2], zoom: ["Zoom", 2], "seite-layout": ["Register Stellwerk", 2], "teil-stellwerk": ["Umschalter Stellwerk", 2],
  "seite-split": ["Register Fahren + Stellwerk", 3], "seite-timetable": ["Register Fahrplan", 3], "seite-turnouts": ["Register Weichen", 3], "seite-signals": ["Register Signale", 3], "seite-light": ["Register Licht", 3],
  "bereich-bedienen": ["Bedienen", 3], "bereich-verwaltung": ["Verwaltung", 3], gleisspannung: ["Gleisspannung schalten", 3], menue: ["Menü", 3], "menue-inhalt": ["Eintrag im Menü", 3], kamera: ["Kamera ein/aus", 3], ablauf: ["Ablauf auslösen", 3],
  fahrplan: ["Auf der Seite Fahrplan", 3], weichen: ["Auf der Seite Weichen", 3], signale: ["Auf der Seite Signale", 3], licht: ["Auf der Seite Licht", 3], verwaltung: ["In der Verwaltung", 3],
};
export function labelOf(key: string): [string, Group] {
  const fn = /^funktion-(\d+)$/.exec(key);
  return fn ? [`Funktion F${fn[1]}`, 1] : LABELS[key] ?? [key, 3];
}
/** Wechsel zwischen Lok und Stellwerk, den eine gemeinsame Ansicht ersparen würde */
export const isSwitchBack = (key: string) => ["teil-lok", "teil-stellwerk", "seite-drive", "seite-layout"].includes(key);

export interface UsageRow { key: string; label: string; group: Group; n: number; handy: number; tablet: number; pc: number; scrolled: number; slips: number }

export function summarize(days: UsageDays, lastDays: number, today = new Date()): { rows: UsageRow[]; total: number; days: number } {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - lastDays + 1);
  const since = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const used = Object.entries(days).filter(([day, sums]) => day >= since && Object.keys(sums).length > 0);
  const rows = new Map<string, UsageRow>();
  for (const [, sums] of used) for (const [id, [n, scrolled, slips]] of Object.entries(sums)) {
    const [device, , key] = id.split("/") as [Device, string, string];
    let r = rows.get(key);
    if (!r) { const [label, group] = labelOf(key); rows.set(key, (r = { key, label, group, n: 0, handy: 0, tablet: 0, pc: 0, scrolled: 0, slips: 0 })); }
    r.n += n; r[device] += n; r.scrolled += scrolled; r.slips += slips;
  }
  const list = [...rows.values()].sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
  return { rows: list, total: list.reduce((s, r) => s + r.n, 0), days: used.length };
}
