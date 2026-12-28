import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * A small JSON file that is read once and written back with a short delay.
 * Without a path nothing is stored (tests). A failing disk must never take the server down.
 */
export class JsonFile<T> {
  /** Files with a write still waiting; flushPending() writes them now and reports failures (restore must not claim success before). */
  private static waiting = new Set<JsonFile<unknown>>();
  private timer?: NodeJS.Timeout;
  private pending?: () => T;
  /** The file on disk could not be used and has not been copied aside yet: flush() does that before it writes. */
  private unsaved = false;
  /** true when the file existed but could not be used (unreadable, damaged, refused by its store). */
  damaged = false;
  /** Names of all files that could not be used since the start, for the message to the user. */
  static readonly damagedFiles = new Set<string>();
  /** Names of files whose last write failed (disk full, read-only): the user must know that changes are not saved. */
  static readonly failingFiles = new Set<string>();

  constructor(private file: string | undefined, private opts: { mode?: number; delayMs?: number } = {}) {}

  /** The parsed content; undefined when there is no file (silent) or it cannot be parsed (logged). */
  read(): T | undefined {
    if (!this.file || !existsSync(this.file)) return undefined;
    try { return JSON.parse(readFileSync(this.file, "utf8")) as T; } catch (e) {
      console.error(`${path.basename(this.file)} nicht lesbar:`, (e as Error).message);
      this.markDamaged();
      return undefined;
    }
  }

  /**
   * The content cannot be used. The original stays where it is; it is copied aside before the first write would replace it
   * (not now, or a server that restarts in a loop would fill the disk with copies).
   */
  markDamaged(): void {
    if (!this.exists()) return;
    this.damaged = this.unsaved = true;
    JsonFile.damagedFiles.add(path.basename(this.file!));
  }

  private exists(): boolean { return !!this.file && existsSync(this.file); }

  /**
   * Copy the file aside as `<file>.invalid-<epoch ms>.json` before a later write replaces it (best effort).
   * Called by stores that could not use what they loaded.
   */
  keepInvalid(): void {
    if (!this.exists()) return;
    if (this.damaged && !this.unsaved) return; // already kept
    this.markDamaged();
    const copy = `${this.file}.invalid-${Date.now()}.json`;
    try {
      try { copyFileSync(this.file!, copy); } catch { renameSync(this.file!, copy); } // no read permission: moving it still works
      this.unsaved = false;
      console.error(`${path.basename(this.file!)}: ungültige Datei aufbewahrt unter`, copy);
    } catch (e) {
      console.error(`${path.basename(this.file!)}: Kopie der ungültigen Datei fehlgeschlagen:`, (e as Error).message);
    }
  }

  private paused = false;

  /**
   * From now on nothing reaches the disk until the returned function is called; what is written meanwhile is forgotten.
   * What was still waiting is written first; throws, and pauses nothing, when that fails.
   */
  pause(): () => void {
    this.flush();
    this.paused = true;
    return () => { this.paused = false; };
  }

  /** Schedule a write; `get` is called when it happens, so several changes in a row cost one write. */
  write(get: () => T) {
    if (!this.file || this.paused) return;
    this.pending = get;
    JsonFile.waiting.add(this as JsonFile<unknown>);
    clearTimeout(this.timer);
    this.schedule(this.opts.delayMs ?? 250);
  }

  private schedule(ms: number) {
    this.timer = setTimeout(() => {
      try { this.flush(); } catch (e) {
        console.error(`could not save ${path.basename(this.file!)}:`, (e as Error).message);
        this.schedule(JsonFile.retryMs);
      }
    }, ms);
    this.timer.unref();
  }

  static retryMs = 15_000;

  /** Write the scheduled content now. Throws when the disk refuses; the write then stays scheduled for the next attempt. */
  flush() {
    const get = this.pending;
    if (!this.file || !get) return;
    clearTimeout(this.timer);
    const file = this.file;
    JsonFile.failingFiles.add(path.basename(file)); // taken back below once it is written
    if (this.unsaved && existsSync(file)) {
      this.keepInvalid();
      if (this.unsaved) throw new Error("die beschädigte Datei ließ sich nicht aufbewahren, sie wird nicht überschrieben");
    }
    mkdirSync(path.dirname(file), { recursive: true });
    // write next to the file and rename: a power cut (Pi!) then leaves the old file instead of half a new one
    writeFileSync(`${file}.tmp`, JSON.stringify(get(), null, 2), { mode: this.opts.mode });
    renameSync(`${file}.tmp`, file);
    JsonFile.failingFiles.delete(path.basename(file));
    if (this.pending === get) { this.pending = undefined; JsonFile.waiting.delete(this as JsonFile<unknown>); }
  }

  /** Flush every file with a waiting write. Throws one error naming all files that could not be written. */
  static flushPending() {
    const failed: string[] = [];
    for (const f of [...JsonFile.waiting]) {
      try { f.flush(); } catch (e) { failed.push(`${path.basename(f.file!)} (${(e as Error).message})`); }
    }
    if (failed.length) throw new Error(`Nicht gespeichert: ${failed.join(", ")}`);
  }
}
