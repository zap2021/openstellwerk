import { createRoot } from "react-dom/client";
import { App } from "./App";
import { CrashGuard } from "./crash";
import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-500.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow-condensed/latin-500.css";
import "@fontsource/barlow-condensed/latin-600.css";
import "@fontsource/barlow-condensed/latin-700.css";
import "./styles.css";
import "./glass.css";
import { applyGlass, applyTheme, migrateStorage, storedGlass, storedTheme } from "./theme";

migrateStorage();
applyTheme(storedTheme());
applyGlass(storedGlass());

createRoot(document.getElementById("root")!).render(<CrashGuard><App /></CrashGuard>);
