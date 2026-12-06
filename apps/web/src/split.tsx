import { useState } from "react";
import type { StationState } from "./api";
import { DriveTab, useNarrow } from "./drive";
import { LayoutTab } from "./layout";

type Run = (p: Promise<unknown>) => Promise<void>;
type Side = "drive" | "layout";
const KEY = "openstellwerk.splitSide";
const read = (): Side => { try { return localStorage.getItem(KEY) === "layout" ? "layout" : "drive"; } catch { return "drive"; } };

/**
 * Fahren und Stellwerk zusammen (#34). Auf breiten Bildschirmen stehen Lok und Stellwerk nebeneinander;
 * auf schmalen zeigt ein Umschalter „Lok | Stellwerk“ immer eine der beiden Ansichten. Die Wahl merkt sich der Browser.
 */
export function SplitTab({ state, run, toAdmin, canScan }: { state: StationState; run: Run; toAdmin?: (page: string) => void; canScan?: boolean }) {
  const narrow = useNarrow("(max-width: 1099px)");
  const [side, setSide] = useState<Side>(read);
  const pick = (s: Side) => { setSide(s); try { localStorage.setItem(KEY, s); } catch { /* private mode */ } };
  const drive = <DriveTab state={state} run={run} toAdmin={toAdmin} canScan={canScan} />;
  const layout = <LayoutTab state={state} run={run} toAdmin={toAdmin} />;
  if (narrow) {
    return (
      <div className="split narrow">
        <nav className="subnav" aria-label="Ansicht">
          <button type="button" className={side === "drive" ? "active" : ""} aria-pressed={side === "drive"} onClick={() => pick("drive")}>Lok</button>
          <button type="button" className={side === "layout" ? "active" : ""} aria-pressed={side === "layout"} onClick={() => pick("layout")}>Stellwerk</button>
        </nav>
        {side === "drive" ? drive : layout}
      </div>
    );
  }
  return <div className="split wide"><div className="split-drive">{drive}</div><div className="split-layout">{layout}</div></div>;
}
