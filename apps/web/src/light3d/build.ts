import {
  AdditiveBlending, Box3, BoxGeometry, BufferGeometry, CatmullRomCurve3, ConeGeometry, CylinderGeometry, DynamicDrawUsage, EdgesGeometry, ExtrudeGeometry, Float32BufferAttribute,
  Group, InstancedBufferAttribute, InstancedMesh, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, Shape, ShaderMaterial, SphereGeometry, Vector2, Vector3,
  type Color, type Material, type Object3D, type Ray, type Raycaster,
} from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { roomSlots, type Light, type Point, type Scenery, type SceneryObject, type Terrain, type Track } from "@openstellwerk/scenery";
import { Palette, type Role } from "./looks";

/** Ein Lichtschein in seinem Bündel. */
export interface Glow { set: (color: Color, opacity: number) => void; strength: number }
/** Fenster oder Leuchte mit eigener Farbe; ohne Lichter bleibt sie dunkel. */
export interface Pane { lights: Light[]; mesh: Mesh<BufferGeometry, MeshBasicMaterial>; glows: Glow[] }

export interface Built {
  root: Group;
  levels: Map<string, Group>;
  /** Lage und Drehung je Objekt, `userData.box` ist sein Umriss darin. */
  objects: Map<string, Object3D>;
  panes: Map<string /* lightId */, Mesh[]>;
  allPanes: Pane[];
  /** Schein über den Dächern: von oben sieht man keine Fenster. */
  roofs: { lights: Light[]; glow: Glow }[];
  roofGlow: Object3D[];
  edges: LineSegments[];
  palette: Palette;
  dispose(): void;
}

/** Dachfarben, die `SceneryObject.roof` nennen kann. */
export const ROOFS: Record<string, Role> = { ziegel: "roof", schiefer: "roof2" };

const FLOOR = 4.2, WINDOW_W = 1.7, WINDOW_H = 2.3;
const noHit = () => {};
const at = <G extends BufferGeometry>(g: G, x: number, y: number, z: number) => g.translate(x, y, z) as G;
const box = (w: number, h: number, d: number) => new BoxGeometry(w, h, d);

/** Feste Zufallszahl 0..1 je Baum, damit der Wald nach jedem Laden gleich aussieht. */
function chance(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

function merged(parts: BufferGeometry[]): BufferGeometry {
  const same = parts.map((g) => { const flat = g.index ? g.toNonIndexed() : g; flat.deleteAttribute("uv"); return flat; });
  return same.length === 1 ? same[0]! : mergeGeometries(same);
}

/** Satteldach längs x über einer Fläche w × d, Unterkante bei y. */
function gable(w: number, d: number, rise: number, over: number, y: number): BufferGeometry {
  const s = new Shape([new Vector2(-d / 2 - over, 0), new Vector2(0, rise), new Vector2(d / 2 + over, 0)]);
  const length = w + 1.4;
  const g = new ExtrudeGeometry(s, { depth: length, bevelEnabled: false });
  return at(g, 0, 0, -length / 2).rotateY(Math.PI / 2).translate(0, y, 0);
}

function terrainShape(t: Terrain, board: Scenery["board"]): BufferGeometry | undefined {
  if (Math.abs(t.height) < 0.01) return undefined;
  const g = new ExtrudeGeometry(new Shape(t.points.map(([x, y]) => new Vector2(x - board.w / 2, board.d / 2 - y))), { depth: Math.abs(t.height), bevelEnabled: false });
  return g.rotateX(-Math.PI / 2).translate(0, Math.min(t.z, t.z + t.height), 0);
}

/** Gleis als Bänder entlang einer gerundeten Linie durch die Punkte. */
function trackBands(t: Track, board: Scenery["board"], y: number): { ballast: BufferGeometry; rails: BufferGeometry[] } | undefined {
  const pts = t.points.filter((p, i) => i === 0 || Math.hypot(p[0] - t.points[i - 1]![0], p[1] - t.points[i - 1]![1]) > 0.01).map(([x, z]) => new Vector3(x - board.w / 2, y, z - board.d / 2));
  const closed = t.closed && pts.length > 2;
  if (closed && pts[0]!.distanceTo(pts.at(-1)!) < 0.01) pts.pop();
  if (pts.length < 2) return undefined;
  const curve = new CatmullRomCurve3(pts, closed && pts.length > 2, "catmullrom", 0.5);
  const n = Math.min(600, Math.max(8, Math.round(curve.getLength() / 2.5)));
  const line = Array.from({ length: n + 1 }, (_, i) => ({ p: curve.getPointAt(i / n), t: curve.getTangentAt(i / n) }));
  const band = (off: number, w: number, h: number) => {
    const pos: number[] = [], idx: number[] = [];
    line.forEach(({ p, t: dir }, i) => {
      for (const side of [off - w / 2, off + w / 2]) pos.push(p.x - dir.z * side, p.y + h, p.z + dir.x * side);
      if (i < n) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    });
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };
  return { ballast: band(0, 4.4, 0.35), rails: [band(-0.85, 0.35, 0.8), band(0.85, 0.35, 0.8)] };
}

/** Alle Lichtscheine einer Art auf einer Ebene in einem Zeichenaufruf. `flat` liegt auf dem Boden, sonst schaut der Schein zur Kamera. */
class GlowBatch {
  private spots: { p: Vector3; size: number }[] = [];
  private values?: InstancedBufferAttribute;
  constructor(private flat: boolean) {}

  add(p: Vector3, size: number, strength: number): Glow {
    const i = this.spots.push({ p, size }) - 1;
    return { strength, set: (c, opacity) => { this.values!.setXYZW(i, c.r, c.g, c.b, opacity); this.values!.needsUpdate = true; } };
  }

  mesh(): InstancedMesh | undefined {
    if (!this.spots.length) return undefined;
    const geometry = new PlaneGeometry(1, 1);
    if (this.flat) geometry.rotateX(-Math.PI / 2);
    this.values = new InstancedBufferAttribute(new Float32Array(this.spots.length * 4), 4).setUsage(DynamicDrawUsage);
    geometry.setAttribute("glow", this.values);
    const m = new InstancedMesh(geometry, new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending,
      vertexShader: `attribute vec4 glow; varying vec4 vGlow; varying vec2 vAt;
void main() {
  vGlow = glow; vAt = uv * 2.0 - 1.0;
  ${this.flat ? "vec4 p = modelViewMatrix * instanceMatrix * vec4(position, 1.0);" : "vec4 p = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0); p.xy += position.xy * instanceMatrix[0][0];"}
  gl_Position = glow.a > 0.0 ? projectionMatrix * p : vec4(2.0, 2.0, 2.0, 1.0);
}`,
      fragmentShader: `varying vec4 vGlow; varying vec2 vAt;
void main() {
  float r = length(vAt);
  float a = r < 0.35 ? mix(1.0, 0.35, r / 0.35) : 0.35 * max(0.0, (1.0 - r) / 0.65);
  gl_FragColor = vec4(vGlow.rgb, vGlow.a * a);
  #include <colorspace_fragment>
}`,
    }), this.spots.length);
    this.spots.forEach(({ p, size }, i) => m.setMatrixAt(i, new Matrix4().makeScale(size, size, size).setPosition(p)));
    m.raycast = noHit;
    return m;
  }
}

/** Gleiche Teile vieler Objekte (Stamm, Krone, Mast) in einem Zeichenaufruf; `userData.ids` nennt das Objekt je Stück. */
class PartBatch {
  private ids: string[] = [];
  private places: Matrix4[] = [];
  constructor(private geometry: BufferGeometry, private role: Role) {}

  add(id: string, m: Matrix4) { this.ids.push(id); this.places.push(m); }

  addTo(level: Group, palette: Palette) {
    if (!this.ids.length) return;
    const m = new InstancedMesh(this.geometry, palette.material(this.role), this.ids.length);
    this.places.forEach((p, i) => m.setMatrixAt(i, p));
    m.castShadow = m.receiveShadow = true;
    m.userData.ids = this.ids;
    level.add(m);
  }
}

/** Baut eine Ebene auf; Koordinaten darin: x nach rechts, y nach oben ab Ebene, z nach vorn, Mitte der Grundfläche im Ursprung. */
class LevelBuilder {
  readonly group = new Group();
  private lines: BufferGeometry[] = [];
  private halos = new GlowBatch(false);
  private pools = new GlowBatch(true);
  private roofPools = new GlowBatch(true);
  private trunks = new PartBatch(at(new CylinderGeometry(0.4, 0.5, 3, 5), 0, 1.5, 0), "trunk");
  private crowns = new PartBatch(at(new ConeGeometry(0.5, 1, 7), 0, 0.5, 0), "tree");
  private poles = new PartBatch(at(new CylinderGeometry(0.28, 0.36, 1, 6), 0, 0.5, 0), "pole");
  private bulb?: SphereGeometry;
  private touch?: Mesh<CylinderGeometry, MeshBasicMaterial>;

  constructor(private s: Scenery, private out: Built) {}

  private mesh(parent: Object3D, geometry: BufferGeometry, material: Material, shadow = true): Mesh {
    const m = new Mesh(geometry, material);
    m.castShadow = shadow;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  /** Kanten sieht man nur am Stelltisch. */
  private outline(g: BufferGeometry, place?: Matrix4) {
    const e = new EdgesGeometry(g, 25);
    this.lines.push(place ? e.applyMatrix4(place) : e);
  }

  ground(terrain: Terrain[], tracks: Track[], kind: "main" | "below" | "above") {
    const { board } = this.s, { palette } = this.out;
    if (kind !== "above") {
      // Tiefere Ebenen ohne Gras und etwas kleiner, damit man sie unter der oberen erkennt
      const inset = kind === "main" ? 0 : Math.min(20, board.w * 0.1, board.d * 0.15);
      const wood = kind === "main" ? at(box(board.w, 4, board.d), 0, -2.4, 0) : at(box(board.w - inset, 2, board.d - inset), 0, -1, 0);
      this.outline(wood);
      this.mesh(this.group, wood, palette.material("board"));
      if (kind === "main") {
        const grass = at(box(board.w, 0.4, board.d), 0, -0.2, 0);
        this.outline(grass);
        this.mesh(this.group, grass, palette.material("grass"));
      }
    }
    const hills = terrain.flatMap((t) => terrainShape(t, board) ?? []);
    for (const h of hills) this.outline(h);
    if (hills.length) this.mesh(this.group, merged(hills), palette.material("hill"));
    // Kreuzende Gleise liegen einen Hauch übereinander, sonst flimmert die Kreuzung
    const bands = tracks.flatMap((t, i) => trackBands(t, board, 0.1 + (i % 5) * 0.02) ?? []);
    if (bands.length) {
      this.mesh(this.group, merged(bands.map((b) => b.ballast)), palette.material("ballast"), false);
      this.mesh(this.group, merged(bands.flatMap((b) => b.rails)), palette.material("rail"), false);
    }
  }

  object(o: SceneryObject, lights: Light[], index: number) {
    const g = new Group();
    g.position.set(o.x - this.s.board.w / 2, o.z, o.y - this.s.board.d / 2);
    g.rotation.y = (-o.rot * Math.PI) / 180;
    g.updateMatrix();
    g.userData.objectId = o.id;
    const outline = new Box3();
    switch (o.kind) {
      case "house": case "hall": this.house(g, o, lights, outline); break;
      case "church": this.church(g, o, lights, outline); break;
      case "lampGroup": this.lamps(g, o, lights, outline); break;
      case "tree": this.trees(g, o, outline); break;
      case "platform": case "street": this.slab(g, o, index, outline); break;
    }
    g.userData.box = outline;
    g.traverse((m) => { m.userData.objectId = o.id; });
    this.group.add(g);
    this.out.objects.set(o.id, g);
  }

  private body(g: Group, walls: BufferGeometry[], roof: BufferGeometry[], o: SceneryObject, wall: Role, roofRole: Role, outline: Box3) {
    for (const p of [...walls, ...roof]) { this.outline(p, g.matrix); p.computeBoundingBox(); outline.union(p.boundingBox!); }
    this.mesh(g, merged(walls), this.out.palette.material(wall, o.color));
    this.mesh(g, merged(roof), this.out.palette.material(roofRole));
  }

  /** Fenster, die immer gemeinsam leuchten: [Breite, Höhe, x, y, z, Richtung]. */
  private windows(g: Group, lights: Light[], list: [w: number, h: number, x: number, y: number, z: number, turn: number][]) {
    const planes = list.map(([w, h, x, y, z, turn]) => new PlaneGeometry(w, h).rotateY(turn).translate(x, y, z));
    const mesh = new Mesh(merged(planes), new MeshBasicMaterial());
    g.add(mesh);
    const glows = lights.length ? list.map(([w, h, x, y, z, turn]) => this.halos.add(new Vector3(x + Math.sin(turn) * 0.6, y, z + Math.cos(turn) * 0.6).applyMatrix4(g.matrix), Math.max(w, h) * 2.6, 0.38)) : [];
    this.pane({ lights, mesh, glows });
  }

  private pane(p: Pane) {
    this.out.allPanes.push(p);
    for (const l of p.lights) {
      const list = this.out.panes.get(l.id);
      if (list) list.push(p.mesh); else this.out.panes.set(l.id, [p.mesh]);
    }
  }

  private roofPool(g: Group, o: SceneryObject, lights: Light[], top: number) {
    if (lights.length) this.out.roofs.push({ lights, glow: this.roofPools.add(new Vector3(0, top + 0.5, 0).applyMatrix4(g.matrix), Math.max(o.w, o.d) * 2.5, 1) });
  }

  private house(g: Group, o: SceneryObject, lights: Light[], outline: Box3) {
    const { w, d } = o, hall = o.kind === "hall", floors = o.floors ?? (hall ? 1 : 2), h = floors * FLOOR + 0.8, rise = d * 0.42;
    const stack = Math.min(1.4, w * 0.2, d * 0.2);
    this.body(g, [at(box(w, h, d), 0, h / 2, 0)], [gable(w, d, rise, 0.9, h), at(box(stack, 4, stack), w * 0.25, h + rise * 0.8, -d * 0.12)],
      o, hall ? "wall3" : "wall", ROOFS[o.roof ?? ""] ?? (hall ? "roof2" : "roof"), outline);
    const slots = roomSlots(floors, lights).map((s) => ({ ...s, floor: Math.min(s.floor, floors - 1) }));
    const n = Math.max(1, Math.round(w / 2 / 4.4)), span = w / 2 / n, ww = Math.min(WINDOW_W, span * 0.6), side = Math.min(WINDOW_W, d * 0.6);
    for (let f = 0; f < floors; f++) for (const part of ["left", "right"] as const) {
      const y = f * FLOOR + 2.9, dir = part === "left" ? -1 : 1;
      const front = Array.from({ length: n }, (_, k) => dir * span * (k + 0.5));
      this.windows(g, lights.filter((_, i) => slots[i]!.floor === f && (slots[i]!.part === "all" || slots[i]!.part === part)), [
        ...front.flatMap((x): [number, number, number, number, number, number][] => [[ww, WINDOW_H, x, y, d / 2 + 0.06, 0], [ww, WINDOW_H, x, y, -d / 2 - 0.06, Math.PI]]),
        [side, WINDOW_H, dir * (w / 2 + 0.06), y, 0, (dir * Math.PI) / 2],
      ]);
    }
    this.roofPool(g, o, lights, h + rise);
  }

  /** Turm links, Schiff rechts; „links“ und „rechts“ am Raum meinen genau das. */
  private church(g: Group, o: SceneryObject, lights: Light[], outline: Box3) {
    const { w, d } = o, k = Math.min(w / 28, d / 10), tower = 7.5 * k, nave = w - tower * 0.75;
    const tx = -w / 2 + tower / 2, nx = w / 2 - nave / 2, rise = d * 0.65;
    const spire = new ConeGeometry(6 * k, 13 * k, 4).rotateY(Math.PI / 4).translate(tx, 27.5 * k, 0);
    this.body(g, [at(box(nave, 9 * k, d), nx, 4.5 * k, 0), at(box(tower, 21 * k, tower), tx, 10.5 * k, 0)], [at(gable(nave - 0.4, d, rise, 0.8 * k, 9 * k), nx, 0, 0)], o, "wall", ROOFS[o.roof ?? ""] ?? "roof", outline);
    this.outline(spire, g.matrix);
    spire.computeBoundingBox();
    outline.union(spire.boundingBox!);
    this.mesh(g, spire, this.out.palette.material("roof2"));
    const slots = roomSlots(1, lights), of = (part: "left" | "right") => lights.filter((_, i) => slots[i]!.part === "all" || slots[i]!.part === part);
    const sides = [1, -1], turn = (s: number) => (s > 0 ? 0 : Math.PI), inner = nave - tower * 0.25;
    this.windows(g, of("left"), sides.flatMap((s): [number, number, number, number, number, number][] => [
      [2 * k, 3 * k, tx, 17 * k, s * (tower / 2 + 0.07), turn(s)], [2 * k, 3 * k, tx + s * (tower / 2 + 0.07), 17 * k, 0, (s * Math.PI) / 2],
    ]));
    this.windows(g, of("right"), sides.flatMap((s) => [0, 1, 2, 3].map((i): [number, number, number, number, number, number] => [Math.min(1.7 * k, inner / 6), 5 * k, w / 2 - inner + (inner * (i + 0.5)) / 4, 5 * k, s * (d / 2 + 0.06), turn(s)])));
    this.roofPool(g, o, lights, 34 * k);
  }

  private lamps(g: Group, o: SceneryObject, lights: Light[], outline: Box3) {
    const h = 7;
    this.bulb ??= new SphereGeometry(0.95, 12, 8);
    // Ein Mast ist zu dünn für den Finger: unsichtbarer Zylinder zum Antippen
    this.touch ??= new Mesh(at(new CylinderGeometry(3, 3, h + 3, 6), 0, h / 2, 0), new MeshBasicMaterial({ visible: false }));
    for (const [x, z] of spots(o)) {
      this.poles.add(o.id, new Matrix4().makeScale(1, h, 1).setPosition(x, 0, z).premultiply(g.matrix));
      const mesh = new Mesh(this.bulb, new MeshBasicMaterial()), up = (y: number) => new Vector3(x, y, z).applyMatrix4(g.matrix);
      mesh.position.set(x, h + 0.6, z);
      const touch = this.touch.clone();
      touch.position.set(x, 0, z);
      g.add(mesh, touch);
      this.pane({ lights, mesh, glows: lights.length ? [this.pools.add(up(0.55), 24, 0.55), this.halos.add(up(h + 0.6), 7, 0.7)] : [] });
      outline.union(new Box3(new Vector3(x - 1, 0, z - 1), new Vector3(x + 1, h + 1.6, z + 1)));
    }
  }

  private trees(g: Group, o: SceneryObject, outline: Box3) {
    spots(o).forEach(([x, z], i) => {
      const width = Math.min(o.w, o.d), h = width * (1.2 + chance(`${o.id}/${i}`) * 0.9), k = width / 6;
      this.trunks.add(o.id, new Matrix4().makeScale(k, k, k).setPosition(x, 0, z).premultiply(g.matrix));
      this.crowns.add(o.id, new Matrix4().makeScale(o.w, h, o.d).setPosition(x, 2.4 * k, z).premultiply(g.matrix));
      outline.union(new Box3(new Vector3(x - o.w / 2, 0, z - o.d / 2), new Vector3(x + o.w / 2, 2.4 * k + h, z + o.d / 2)));
    });
  }

  private slab(g: Group, o: SceneryObject, index: number, outline: Box3) {
    // Straßen kreuzen sich: je Stück eine andere Höhe gegen das Flimmern
    const h = o.kind === "platform" ? 1.7 : 0.25 + (index % 8) * 0.02;
    const geometry = at(box(o.w, h, o.d), 0, h / 2, 0);
    if (o.kind === "platform") this.outline(geometry, g.matrix);
    geometry.computeBoundingBox();
    outline.copy(geometry.boundingBox!);
    this.mesh(g, geometry, this.out.palette.material("street", o.color));
  }

  finish() {
    for (const parts of [this.trunks, this.crowns, this.poles]) parts.addTo(this.group, this.out.palette);
    const halos = this.halos.mesh(), pools = this.pools.mesh(), roofs = this.roofPools.mesh();
    for (const m of [halos, pools, roofs]) if (m) this.group.add(m);
    if (roofs) { roofs.visible = false; this.out.roofGlow.push(roofs); }
    if (!this.lines.length) return;
    const lines = new LineSegments(merged(this.lines), new LineBasicMaterial({ color: "#6f8ba3", transparent: true, opacity: 0.7 }));
    lines.raycast = noHit;
    lines.visible = false;
    this.out.edges.push(lines);
    this.group.add(lines);
  }
}

const spots = (o: SceneryObject): Point[] => (o.points?.length ? o.points : [[0, 0]]);

/** Baut den Plan aus reinen three-Objekten, läuft ohne WebGL. In three: X = x − w/2, Y = Höhe, Z = y − d/2. */
export function buildScenery(s: Scenery): Built {
  const out: Built = { root: new Group(), levels: new Map(), objects: new Map(), panes: new Map(), allPanes: [], roofs: [], roofGlow: [], edges: [], palette: new Palette(), dispose };
  const lights = new Map<string, Light[]>();
  for (const l of s.lights) { const list = lights.get(l.objectId); if (list) list.push(l); else lights.set(l.objectId, [l]); }
  // Die Grundfläche mit Gras gehört zur Ebene an der Oberkante; höhere Ebenen bekommen keine Platte, sie verdeckte alles darunter
  const main = s.levels.reduce((a, b) => (Math.abs(b.z) < Math.abs(a.z) ? b : a));
  for (const level of s.levels) {
    const b = new LevelBuilder(s, out), here = <T extends { levelId: string }>(list: T[]) => list.filter((x) => x.levelId === level.id);
    b.group.position.y = level.z;
    b.ground(here(s.terrain), here(s.tracks), level === main ? "main" : level.z < main.z ? "below" : "above");
    here(s.objects).forEach((o, i) => b.object(o, lights.get(o.id) ?? [], i));
    b.finish();
    out.levels.set(level.id, b.group);
    out.root.add(b.group);
  }
  out.root.updateMatrixWorld(true);
  return out;

  function dispose() {
    const parts = new Set<{ dispose(): void }>();
    out.root.traverse((o) => {
      if (o instanceof InstancedMesh) parts.add(o);
      const { geometry, material } = o as Partial<Mesh>;
      if (geometry) parts.add(geometry);
      if (material) parts.add(material as Material);
    });
    for (const p of parts) p.dispose();
  }
}

/**
 * Objekt unter dem Strahl, nur auf sichtbaren Ebenen. Grundfläche und Gelände verdecken, was dahinter liegt;
 * durch Objekte, die `pickable` ablehnt, geht der Strahl hindurch.
 */
export function pickObject(b: Built, ray: Raycaster, pickable: (id: string) => boolean = () => true): string | undefined {
  for (const hit of ray.intersectObjects([...b.levels.values()].filter((l) => l.visible), true)) {
    const { ids, objectId } = hit.object.userData as { ids?: string[]; objectId?: string };
    const id = ids ? ids[hit.instanceId!] : objectId;
    if (id === undefined) return undefined;
    if (pickable(id)) return id;
  }
  return undefined;
}

/** Punkt des Plans, an dem der Strahl die Höhe z trifft. */
export function groundPoint(ray: Ray, board: Scenery["board"], z: number): Point | undefined {
  const t = (z - ray.origin.y) / ray.direction.y;
  if (!Number.isFinite(t) || t < 0) return undefined;
  return [ray.origin.x + ray.direction.x * t + board.w / 2, ray.origin.z + ray.direction.z * t + board.d / 2];
}
