import type { FastifyInstance } from "fastify";
import { validateLayout, type Layout } from "@openstellwerk/protocol";
import { validateSettings, validateTrains, validateTrips, type Train, type Trip } from "@openstellwerk/timetable";
import type { Camera, CameraStore } from "./cameras.js";
import { JsonFile } from "./json-file.js";
import { parseGarage, type Garage, type GarageLoco } from "./garage.js";
import { checkJpeg, parseAddress, syncGarageImages, type LocoImageStore } from "./loco-images.js";
import type { SignalBox } from "./layout.js";
import type { TimetableRunner } from "./timetable.js";
import type { TrainStore } from "./trains.js";
import { AutomationStore, type Automation } from "./automations.js";
import { CalibrationStore, type Calibration } from "./calibration.js";
import { CvProfileStore, type CvProfile } from "./cv-profiles.js";
import { validateRules, type LayoutRule, type LayoutRuleStore } from "./layout-rules.js";
import { parseAchievements, type AchievementStore } from "./achievements.js";
import { validateScenery, type Scenery } from "@openstellwerk/scenery";
import type { SceneryStore } from "./scenery.js";
import { DeviceStore } from "./lighting.js";
import { ZoneStore, type Zone } from "./zones.js";
import type { Device } from "./wled.js";
import { parseUsers, type User, type UserStore } from "./users.js";

/**
 * Backup of everything the user maintains in this application and that is NOT stored on the command station:
 *  - garage: locos added by hand or found by the scan, their names and function labels
 *  - layout: track diagram, blocks and routes
 *  - cameras: configured cameras (passwords only on request)
 *  - trains and timetable: trains (without their location), trips and the lateness setting
 *  - automations: per-loco triggers, conditions and actions
 *  - layoutRules: rules of the layout (a detector triggers turnouts, signals, routes or a loco stop)
 *  - scenery: plan of the layout (houses, tracks, lights)
 *  - lighting: light devices (ESP); what is switched on is not part of it
 *  - zones: camera zones (polygon in the picture of a camera); they need their camera, so the check runs against the cameras after the restore
 *  - calibration: measured speed tables of the locos
 *  - cvProfiles: CV values the user has read from a decoder and saved
 *  - achievements: score and counters of the layout and of each user
 *  - users: accounts with roles and password hashes (never plain passwords); a backup needs at least one active admin
 * Loco speeds, turnout positions, clock and network settings live on the Z21, the CVs in use in the decoders; they are not part of it.
 */
export const BACKUP_FORMAT = "openstellwerk-backup";
/** Sicherungen aus der Zeit, als das Projekt noch „z21-web“ hieß, bleiben lesbar. */
export const LEGACY_BACKUP_FORMAT = "z21-web-backup";
export const BACKUP_PARTS = ["garage", "layout", "cameras", "trains", "timetable", "locoImages", "automations", "layoutRules", "calibration", "cvProfiles", "achievements", "users", "scenery", "lighting", "zones"] as const;
export type BackupPart = (typeof BACKUP_PARTS)[number];

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: 1;
  createdAt: string;
  garage?: GarageLoco[];
  layout?: Layout;
  cameras?: Partial<Camera>[];
  trains?: Omit<Train, "location">[];
  /** address → base64 of the small JPEG; only present when there are pictures (and they were asked for) */
  locoImages?: Record<string, string>;
  timetable?: { trips: Trip[]; settings: { lateLimit: number } };
  automations?: Record<string, Automation[]>;
  /** rules of the layout (detector → turnout, signal, route, loco stop) */
  layoutRules?: LayoutRule[];
  /** speed tables per loco address */
  calibration?: Record<string, Calibration>;
  /** saved CV values per loco address */
  cvProfiles?: Record<string, CvProfile>;
  achievements?: ReturnType<AchievementStore["export"]>;
  users?: User[];
  scenery?: Scenery;
  lighting?: { devices: Device[] };
  zones?: Zone[];
}

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export class BackupService {
  constructor(private garage: Garage, private box: SignalBox, private cameras: CameraStore, private trains: TrainStore, private timetable: TimetableRunner, private images: LocoImageStore, private changed: () => void = () => {}, private extras: { automations?: AutomationStore; achievements?: AchievementStore; users?: UserStore; layoutRules?: LayoutRuleStore; calibration?: CalibrationStore; cvProfiles?: CvProfileStore; scenery?: SceneryStore; lighting?: DeviceStore; zones?: ZoneStore; holdLamps?: <T>(f: () => T) => T; holdRules?: <T>(f: () => T) => T } = {}) {}

  create(opts: { passwords?: boolean; images?: boolean } = {}): Backup {
    const locoImages: Record<string, string> = {};
    if (opts.images !== false) for (const l of this.garage.list()) { const bytes = this.images.get(l.address); if (bytes) locoImages[l.address] = bytes.toString("base64"); }
    return {
      format: BACKUP_FORMAT,
      version: 1,
      createdAt: new Date().toISOString(),
      garage: this.garage.list(),
      layout: this.box.get(),
      cameras: this.cameras.list().map((c) => (opts.passwords ? c : { ...c, password: undefined })),
      trains: this.trains.list().map(({ location: _l, ...t }) => t),
      timetable: { trips: this.timetable.get().trips, settings: { lateLimit: this.timetable.get().lateLimit } },
      ...(Object.keys(locoImages).length ? { locoImages } : {}),
      ...(this.extras.automations ? { automations: this.extras.automations.all() } : {}),
      // also when empty: restoring must bring back "none" as well
      ...(this.extras.layoutRules ? { layoutRules: this.extras.layoutRules.list() } : {}),
      ...(this.extras.calibration ? { calibration: this.extras.calibration.all() } : {}),
      ...(this.extras.cvProfiles ? { cvProfiles: this.extras.cvProfiles.all() } : {}),
      ...(this.extras.achievements ? { achievements: this.extras.achievements.export() } : {}),
      ...(this.extras.scenery ? { scenery: this.extras.scenery.get() } : {}),
      ...(this.extras.lighting ? { lighting: { devices: this.extras.lighting.list() } } : {}),
      ...(this.extras.zones ? { zones: this.extras.zones.list() } : {}),
      ...(this.extras.users && this.extras.users.count() ? { users: this.extras.users.all() } : {}),
    };
  }

  /**
   * Restore the chosen parts. Everything is checked before anything is replaced: if one part is bad, nothing changes.
   * @returns what was restored, for the confirmation message
   */
  restore(input: unknown, parts: readonly BackupPart[] = BACKUP_PARTS): { restored: Record<string, number> } {
    // Gleisbild und Lichtplan werden nacheinander ersetzt; dazwischen darf keine Lampe schalten, deren Adresse gerade erst frei scheint.
    // Ebenso darf keine Regel auf einen Zwischenstand auslösen, etwa eine alte auf das neue Gleisbild. Regeln allein kennen keinen Zwischenstand: Was sich an ihnen nicht ändert, läuft weiter.
    const { holdLamps = (f) => f(), holdRules = (f) => f() } = this.extras;
    const file = (input ?? {}) as Record<string, unknown>, replace = () => this.replace(input, parts);
    const rules = (["layout", "zones"] as const).some((p) => parts.includes(p) && file[p] !== undefined);
    return holdLamps(() => (rules ? holdRules(replace) : replace()));
  }

  private replace(input: unknown, parts: readonly BackupPart[]): { restored: Record<string, number> } {
    const b = (input ?? {}) as Record<string, unknown>;
    if (b.format !== BACKUP_FORMAT && b.format !== LEGACY_BACKUP_FORMAT) throw httpError(400, "Das ist keine Sicherungsdatei dieser Anwendung");
    if (b.version !== 1) throw httpError(400, `Sicherungsversion ${String(b.version)} wird nicht unterstützt`);
    const chosen = parts.filter((p) => b[p] !== undefined);
    if (!chosen.length) throw httpError(400, "Die Datei enthält nichts von dem, was wiederhergestellt werden soll");

    // 1. check everything
    const check = (fn: () => unknown) => { try { return fn(); } catch (e) { throw httpError(400, (e as Error).message); } };
    const garage = chosen.includes("garage") ? (check(() => parseGarage(b.garage)) as GarageLoco[]) : undefined;
    const layout = chosen.includes("layout") ? (check(() => validateLayout(b.layout)) as Layout) : undefined;
    const cameras = chosen.includes("cameras") ? b.cameras : undefined;
    const camerasAfter = cameras !== undefined ? this.cameras.check(cameras) : undefined;
    const zones = chosen.includes("zones") && this.extras.zones ? (check(() => ZoneStore.parse(b.zones)) as Zone[]) : undefined;
    // Zonen und Kameras gehören zusammen: geprüft wird immer der Stand nach der Wiederherstellung.
    const cameraIds = new Set((camerasAfter ?? this.cameras.list()).map((c) => c.id));
    if (zones) check(() => ZoneStore.checkCameras(zones, cameraIds));
    else if (camerasAfter) {
      const lost = this.extras.zones?.list().find((z) => !cameraIds.has(z.cameraId));
      if (lost) throw httpError(400, `Die Zone „${lost.name}“ braucht eine Kamera, und die fehlt in dieser Sicherung. Wähle auch die Kamerazonen aus, oder lösche die Zone vorher.`);
    }
    const busy = (layout || zones) && this.box.busyReason();
    if (busy) throw httpError(409, busy);

    const t = (b.timetable ?? {}) as Record<string, unknown>;
    const layoutAfter = layout ?? this.box.get();
    const trains = chosen.includes("trains")
      ? (check(() => validateTrains(b.trains, { blockIds: new Set((layoutAfter.blocks ?? []).map((x) => x.id)) })) as Train[])
      : undefined;
    const trainIds = new Set((trains ?? this.trains.list()).map((x) => x.id));
    const routeIds = new Set((layoutAfter.routes ?? []).map((r) => r.id));
    let timetable: { trips: Trip[]; lateLimit: number } | undefined;
    if (chosen.includes("timetable")) {
      const trips = check(() => validateTrips(t.trips, { trainIds, routeIds })) as Trip[];
      const settings = check(() => validateSettings(t.settings)) as { lateLimit: number };
      timetable = { trips, lateLimit: settings.lateLimit };
      if (this.timetable.hasRunningDeparture()) throw httpError(409, "Es läuft gerade eine Fahrt; zuerst beenden");
    } else if (trains) {
      const orphan = this.timetable.get().trips.find((x) => !trainIds.has(x.trainId));
      if (orphan) throw httpError(400, `Fahrt ${orphan.id} verweist auf einen Zug, den es nach der Wiederherstellung nicht mehr gibt`);
    }
    if (layout && !timetable) {
      // The trips stay as they are, so they must still fit the routes of the layout that replaces the current one.
      const orphan = this.timetable.get().trips.find((x) => !routeIds.has(x.routeId));
      if (orphan) throw httpError(400, `Fahrt ${orphan.id} verweist auf eine Fahrstraße, die es nach der Wiederherstellung nicht mehr gibt`);
    }

    // Pictures belong to locos that exist after the restore: the garage of the file if it is restored, else the current one.
    const locoImages = chosen.includes("locoImages")
      ? (check(() => parseLocoImages(b.locoImages, new Set((garage ?? this.garage.list()).map((l) => l.address)))) as Map<number, Buffer>)
      : undefined;

    const automations = chosen.includes("automations") && this.extras.automations ? (check(() => AutomationStore.parseAll(b.automations)) as ReturnType<typeof AutomationStore.parseAll>) : undefined;
    const layoutRules = chosen.includes("layoutRules") && this.extras.layoutRules ? (check(() => validateRules(b.layoutRules)) as LayoutRule[]) : undefined;
    const calibration = chosen.includes("calibration") && this.extras.calibration ? (check(() => CalibrationStore.parseAll(b.calibration)) as Map<number, Calibration>) : undefined;
    const cvProfiles = chosen.includes("cvProfiles") && this.extras.cvProfiles ? (check(() => CvProfileStore.parseAll(b.cvProfiles)) as Map<number, CvProfile>) : undefined;
    const achievements = chosen.includes("achievements") && this.extras.achievements ? (check(() => parseAchievements(b.achievements)) as ReturnType<typeof parseAchievements>) : undefined;

    const scenery = chosen.includes("scenery") && this.extras.scenery ? (check(() => validateScenery(b.scenery)) as Scenery) : undefined;
    const lightDevices = chosen.includes("lighting") && this.extras.lighting ? (check(() => DeviceStore.parse(b.lighting)) as Device[]) : undefined;

    const users = chosen.includes("users") && this.extras.users ? (check(() => parseUsers(b.users)) as User[]) : undefined;
    if (users && users.length === 0) throw httpError(400, "Die Sicherung enthält keine Benutzer");

    // 2. apply. Garage and pictures (files) are the parts that can fail on disk: if one of them does, put both back as they were.
    const garageBefore = this.garage.list();
    const imagesBefore = new Map(this.images.addresses().map((a) => [a, this.images.get(a)!] as const));
    const restored: Record<string, number> = {};
    try {
      if (garage) { this.garage.replaceAll(garage); restored.garage = garage.length; }
      if (locoImages) {
        for (const a of this.images.addresses()) if (!locoImages.has(a)) this.images.remove(a);
        for (const [a, bytes] of locoImages) this.images.set(a, bytes);
        restored.locoImages = locoImages.size;
      }
      if (garage || locoImages) syncGarageImages(this.garage, this.images); // versions of the pictures, pictures of locos that are gone
    } catch (e) {
      this.rollbackGarageAndImages(garageBefore, imagesBefore);
      throw e;
    }
    // Vor dem Gleisbild: Sonst gälte es kurz mit den alten Zonenzuständen, und eine Regel könnte darauf auslösen.
    if (cameras !== undefined) restored.cameras = this.cameras.replaceAll(cameras).length;
    if (zones) { this.extras.zones!.replaceAll(zones); restored.zones = zones.length; }
    if (layout) { this.box.save(layout); restored.layout = layout.tiles.length; }
    if (trains) { this.trains.replaceAll(trains); restored.trains = trains.length; }
    if (timetable) { this.timetable.replaceAll(timetable); restored.timetable = timetable.trips.length; }
    if (automations) { this.extras.automations!.replaceAll(automations); restored.automations = [...automations.values()].reduce((n, l) => n + l.length, 0); }
    if (layoutRules) { this.extras.layoutRules!.replaceAll(layoutRules); restored.layoutRules = layoutRules.length; }
    if (calibration) { this.extras.calibration!.replaceAll(calibration); restored.calibration = calibration.size; }
    if (cvProfiles) { this.extras.cvProfiles!.replaceAll(cvProfiles); restored.cvProfiles = cvProfiles.size; }
    if (achievements) { this.extras.achievements!.replace(achievements); restored.achievements = Object.keys(achievements.anlage.unlocked).length + Object.keys(achievements.users).length; }
    if (scenery) { this.extras.scenery!.replaceAll(scenery); restored.scenery = scenery.objects.length; }
    if (lightDevices) { this.extras.lighting!.replaceAll({ devices: lightDevices }); restored.lighting = lightDevices.length; }
    if (users) { this.extras.users!.replaceAll(users); restored.users = users.length; }
    this.changed(); // browsers and rules get the new state right away, also when it cannot be saved
    // The stores write with a delay and only log a failing disk: without this the restore would report success
    // although after a restart the old data comes back.
    try { JsonFile.flushPending(); } catch (e) { throw httpError(500, `Wiederherstellung angewendet, aber nicht gespeichert: ${(e as Error).message}`); }
    return { restored };
  }

  /** Best effort: bring garage and picture files back to what they were before a failed restore. */
  private rollbackGarageAndImages(garage: GarageLoco[], images: Map<number, Buffer>) {
    try {
      for (const a of this.images.addresses()) if (!images.has(a)) this.images.remove(a);
      for (const [a, bytes] of images) if (!this.images.get(a)?.equals(bytes)) this.images.set(a, bytes);
      this.garage.replaceAll(garage);
    } catch { /* the original error is the one to report */ }
  }
}

/** Strict check of the pictures in a backup file: known address, valid base64, a real small JPEG. */
function parseLocoImages(raw: unknown, addresses: Set<number>): Map<number, Buffer> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Lok-Bilder: Liste erwartet");
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 1000) throw new Error("Lok-Bilder: zu viele Einträge");
  const out = new Map<number, Buffer>();
  for (const [key, value] of entries) {
    const address = parseAddress(key);
    if (!addresses.has(address)) throw new Error(`Lok-Bild ${address}: Diese Lok gibt es nach der Wiederherstellung nicht`);
    if (typeof value !== "string" || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error(`Lok-Bild ${address}: kein gültiges Base64`);
    try { out.set(address, checkJpeg(Buffer.from(value, "base64"))); } catch (e) { throw new Error(`Lok-Bild ${address}: ${(e as Error).message}`); }
  }
  return out;
}

export function registerBackupRoutes(app: FastifyInstance, service: BackupService) {
  // GET so the browser can simply download it; passwords only when asked for
  app.get<{ Querystring: { passwords?: string; images?: string } }>("/api/backup", async (req, reply) => {
    const date = new Date().toISOString().slice(0, 10);
    reply.header("content-disposition", `attachment; filename="openstellwerk-backup-${date}.json"`).header("cache-control", "no-store");
    return service.create({ passwords: req.query.passwords === "1", images: req.query.images !== "0" });
  });
  app.post<{ Body: { backup?: unknown; parts?: string[] } }>("/api/backup/restore", { bodyLimit: 64 * 1024 * 1024 }, async (req) => {
    if (req.body?.parts !== undefined && !Array.isArray(req.body.parts)) throw httpError(400, "parts: Liste erwartet");
    const parts = (req.body?.parts ?? [...BACKUP_PARTS]).filter((p): p is BackupPart => (BACKUP_PARTS as readonly string[]).includes(p));
    return service.restore(req.body?.backup, parts);
  });
}
