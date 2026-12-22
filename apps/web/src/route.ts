import { useCallback, useEffect, useRef, useState } from "react";
import { hasUnsaved, mayLeave } from "./unsaved";

/**
 * Where the user is, kept in the URL hash so a reload stays in place:
 *   #/                       Bedienen (default)
 *   #/bedienen/<seite>       Bedienen, ausgewähltes Register
 *   #/verwaltung[/<seite>]   Verwaltung
 *   #/profil                 own profile (name, password, achievements)
 *   #/anzeige                read-only second screen
 */
const OPERATE_PAGES = ["drive", "layout", "split", "timetable", "turnouts", "signals", "light"] as const;
export type OperatePage = (typeof OPERATE_PAGES)[number];
export type Route = { area: "operate"; page?: OperatePage } | { area: "admin"; page?: string } | { area: "profile" } | { area: "display" };

export function parseRoute(hash: string): Route {
  const [first, second] = hash.replace(/^#\/?/, "").split("/");
  if (first === "anzeige") return { area: "display" };
  if (first === "profil") return { area: "profile" };
  if (first === "verwaltung") return second ? { area: "admin", page: second } : { area: "admin" };
  if (first === "bedienen") {
    const page = OPERATE_PAGES.find((name) => name === second);
    if (page) return { area: "operate", page };
  }
  return { area: "operate" };
}

export function routeHash(r: Route): string {
  if (r.area === "display") return "#/anzeige";
  if (r.area === "profile") return "#/profil";
  if (r.area === "admin") return r.page ? `#/verwaltung/${r.page}` : "#/verwaltung";
  return r.page ? `#/bedienen/${r.page}` : "#/";
}

export function useRoute(): [Route, (r: Route) => void] {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const shown = useRef(window.location.hash);
  useEffect(() => {
    const show = () => { shown.current = window.location.hash; setRoute(parseRoute(window.location.hash)); };
    const on = () => {
      if (window.location.hash === shown.current) return; // put back below
      if (!hasUnsaved()) { show(); return; }
      // Back button or a link: stay until the operator has agreed.
      const wanted = window.location.hash;
      window.history.replaceState(null, "", shown.current || "#/");
      void mayLeave().then((ok) => { if (ok) { window.location.hash = wanted; } });
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const go = useCallback((r: Route) => { void mayLeave().then((ok) => { if (ok) window.location.hash = routeHash(r); }); }, []);
  return [route, go];
}
