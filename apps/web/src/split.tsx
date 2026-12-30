import { useState } from "react";
import type { StationState } from "./api";
import { DriveTab, useNarrow } from "./drive";
import { LayoutTab } from "./layout";
import { UiIcon } from "./ui-icon";

type Run = (p: Promise<unknown>) => Promise<void>;
type Side = "drive" | "layout";
const KEY = "openstellwerk.splitSide";
const read = (): Side => { try { return localStorage.getItem(KEY) === "layout" ? "layout" : "drive"; } catch { return "drive"; } };

/**
 * Fahren und Stellwerk zusammen (#34). Auf breiten Bildschirmen stehen Lok und Stellwerk nebeneinander,
 * darüber liegt die Lokleiste. Auf schmalen zeigt ein Umschalter „Lok | Stellwerk“ immer eine der beiden Ansichten. Die Wahl merkt sich der Browser.
 */
export function SplitTab({ state, run, toAdmin, fresh }: { state: StationState; run: Run; toAdmin?: (page: string) => void; fresh: boolean }) {
  const narrow = useNarrow("(max-width: 1099px)");
  const [side, setSide] = useState<Side>(read);
  const pick = (s: Side) => { setSide(s); try { localStorage.setItem(KEY, s); } catch { /* private mode */ } };
  /** Platz der Lokleiste über beiden Spalten; erst nach dem ersten Zeichnen bekannt. */
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const drive = <DriveTab state={state} run={run} toAdmin={toAdmin} fresh={fresh} strip={(!narrow && bar) || "inline"} />;
  const layout = <LayoutTab state={state} run={run} toAdmin={toAdmin} fresh={fresh} slim />;
  if (narrow) {
    return (
      <div className="split narrow">
        <nav className="subnav split-nav" aria-label="Teilansicht">
          <button type="button" data-use="teil-lok" className={side === "drive" ? "active" : ""} aria-pressed={side === "drive"} onClick={() => pick("drive")}><UiIcon name="drive" />Lok</button>
          <button type="button" data-use="teil-stellwerk" className={side === "layout" ? "active" : ""} aria-pressed={side === "layout"} onClick={() => pick("layout")}><UiIcon name="layout" />Stellwerk</button>
        </nav>
        {side === "drive" ? drive : layout}
      </div>
    );
  }
  return <div className="split wide"><div className="split-locos" ref={setBar} /><div className="split-drive">{drive}</div><div className="split-layout">{layout}</div></div>;
}
