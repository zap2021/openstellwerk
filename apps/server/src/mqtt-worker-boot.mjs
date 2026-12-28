// Ein Worker startet nicht direkt aus TypeScript: Diese Datei meldet erst den Übersetzer an.
import { register } from "tsx/esm/api";
register();
await import("./mqtt-worker.ts");
