import {
  Box3, BufferGeometry, CanvasTexture, Color, DirectionalLight, EdgesGeometry, BoxGeometry, Group, HemisphereLight, InstancedMesh, Line, LineBasicMaterial, LineSegments, Matrix4, MOUSE, OrthographicCamera, PCFShadowMap,
  PerspectiveCamera, Points, PointsMaterial, Quaternion, Raycaster, Scene, Sprite, SpriteMaterial, SRGBColorSpace, TOUCH, Vector2, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Light, Point, Scenery } from "@openstellwerk/scenery";
import type { LightingView, LightView } from "../api";
import { buildScenery, groundPoint, pickObject, type Built } from "./build";
import { atmosphere, glowOpacity, isLost, paneColor, paneLight, type Look } from "./looks";

export type { Look } from "./looks";

export interface PlanSceneOptions {
  /** Angetipptes Objekt, ohne Angabe daneben getippt; `at` ist die Stelle auf dem Bildschirm. */
  pick: (objectId: string | undefined, at: { clientX: number; clientY: number }) => void;
  /** Der Browser hat die Grafik weggenommen und nicht zurückgegeben: Hier kommt kein Bild mehr. */
  lost: () => void;
  /** Welche Objekte Antippen trifft; durch die übrigen geht es hindurch. Fehlt es, sind es alle. */
  pickable?: (objectId: string) => boolean;
}

/** Linie im Plan, die gerade gezeichnet wird oder gewählt ist; `height` über der Ebene. */
export interface Sketch { levelId: string; points: Point[]; closed: boolean; height: number }

export const TAP_PX = 7;
const LOST_MS = 3000, SIGN_PX = 26, SIGN_TOP_PX = 18; // von oben kleiner, sonst verdeckt es am Handy das ganze Haus

interface Size { w: number; h: number }
export interface TopTurn { portrait: boolean; tall: boolean }
/**
 * Liegt der Plan „Von oben“ hochkant (um 90° gedreht)? Neu entschieden wird nur ohne `before` oder wenn sich das Fenster gedreht hat.
 * Die Raumtafel macht die Bühne am Handy niedriger: Danach darf sich nichts richten, sonst dreht sich der Plan unter dem Finger.
 */
export function topTurn(before: TopTurn | undefined, win: Size, stage: Size): TopTurn {
  const portrait = win.h > win.w;
  return before?.portrait === portrait ? before : { portrait, tall: portrait || stage.h > stage.w };
}

/** Um wie viel lo..hi rücken muss, um mit Rand in 0..size zu liegen; passt es nicht hinein, nur bis es den Platz füllt. */
export function shiftInto(lo: number, hi: number, size: number, margin = 8): number {
  const start = margin - lo, end = size - margin - hi; // Weg, bis der Anfang bzw. das Ende am Rand liegt
  return Math.max(Math.min(start, end), Math.min(0, Math.max(start, end)));
}

function warningSign(): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  g.lineJoin = "round";
  g.beginPath(); g.moveTo(32, 8); g.lineTo(58, 55); g.lineTo(6, 55); g.closePath();
  g.lineWidth = 9; g.strokeStyle = "#0f1a24"; g.stroke();
  g.lineWidth = 3; g.strokeStyle = g.fillStyle = "#ff9a1f"; g.fill(); g.stroke();
  g.fillStyle = "#0f1a24"; g.fillRect(29, 24, 6, 17); g.fillRect(29, 45, 6, 6);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

/** Zeichnet den Plan und nimmt Drehen, Zoomen und Antippen entgegen. Gezeichnet wird nur, wenn sich etwas geändert hat. Ohne WebGL wirft der Konstruktor. */
export class PlanScene {
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private persp = new PerspectiveCamera(38, 1, 5, 2000);
  private ortho = new OrthographicCamera(-1, 1, 1, -1, 1, 2500);
  private controls: OrbitControls;
  private hemi = new HemisphereLight(0xffffff, 0x556655, 1);
  private sun = new DirectionalLight(0xffffff, 2);
  private mark = new LineSegments(new EdgesGeometry(new BoxGeometry(1, 1, 1)), new LineBasicMaterial({ color: "#ffb81c" }));
  private line = new Line(new BufferGeometry(), new LineBasicMaterial({ color: "#ffb81c", depthTest: false }));
  private dots = new Points(this.line.geometry, new PointsMaterial({ color: "#ffb81c", size: 9, sizeAttenuation: false, depthTest: false }));
  private signs = new Group();
  private signMaterial = new SpriteMaterial({ map: warningSign(), depthTest: false, depthWrite: false });
  private resizes: ResizeObserver;
  private built?: Built;
  private scenery?: Scenery;
  private lights: LightingView["lights"] = {};
  private hidden = new Set<string>();
  private board = { w: 300, d: 150 };
  private selected?: string;
  private look: Look = "mini";
  private mode: "3d" | "top" = "3d";
  private turn?: TopTurn;
  /** Verschiebung durch `reveal`, die beim Schließen der Tafel zurückgeht. */
  private revealed?: { by: Vector3; target: Vector3 };
  private dark = 0;
  private frame = 0;
  private down?: { id: number; x: number; y: number };
  private contextGone = false;
  private lostTimer?: ReturnType<typeof setTimeout>;

  constructor(private host: HTMLElement, private o: PlanSceneOptions) {
    this.renderer = new WebGLRenderer({ antialias: true, powerPreference: "low-power" });
    const { shadowMap, domElement: canvas } = this.renderer;
    shadowMap.enabled = true;
    shadowMap.type = PCFShadowMap;
    shadowMap.autoUpdate = false; // die Sonne steht still, neu nur mit Plan oder Ebenen
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0008;
    this.sun.shadow.normalBias = 0.4;
    this.mark.matrixAutoUpdate = false;
    this.mark.visible = false;
    for (const o of [this.line, this.dots]) { o.visible = false; o.frustumCulled = false; o.renderOrder = 9; }
    this.scene.add(this.hemi, this.sun, this.mark, this.signs, this.line, this.dots);
    host.append(canvas);
    this.controls = new OrbitControls(this.persp, canvas);
    this.controls.enableDamping = false;
    this.controls.maxPolarAngle = 1.45;
    this.controls.minZoom = 0.7;
    this.controls.maxZoom = 15;
    this.controls.addEventListener("change", this.redraw);
    canvas.addEventListener("pointerdown", this.onDown);
    canvas.addEventListener("pointerup", this.onUp);
    canvas.addEventListener("pointercancel", this.onCancel);
    canvas.addEventListener("webglcontextlost", this.onLost);
    canvas.addEventListener("webglcontextrestored", this.onRestored);
    this.resizes = new ResizeObserver(() => { this.resize(); this.draw(); });
    this.resizes.observe(host);
    this.resize();
    this.resetCamera();
  }

  setScenery(s: Scenery): void {
    this.built?.dispose();
    if (this.built) this.scene.remove(this.built.root);
    this.scenery = s;
    this.built = buildScenery(s);
    this.scene.add(this.built.root);
    const { w, d } = s.board, r = Math.hypot(w, d) / 2 + 20, k = this.scale(s.board);
    this.sun.position.set(100 * k, 199 * k, 150 * k);
    Object.assign(this.sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 1, far: 270 * k + r + 300 });
    this.sun.shadow.camera.updateProjectionMatrix();
    if (w !== this.board.w || d !== this.board.d) {
      this.board = { w, d };
      this.resize();
      this.resetCamera();
    }
    this.showLevels();
  }

  setLights(l: LightingView): void { this.lights = l.lights; this.paint(); }
  setLook(l: Look): void { this.look = l; this.paint(); }

  /** Stellt auch den Ausschnitt zurück, falls sich jemand verlaufen hat. */
  setMode(m: "3d" | "top"): void {
    this.mode = m;
    this.turn = undefined;
    this.resize();
    this.resetCamera();
    this.paint();
  }

  setLevelVisible(id: string, on: boolean): void {
    if (on) this.hidden.delete(id); else this.hidden.add(id);
    this.showLevels();
  }

  select(objectId?: string): void {
    this.selected = objectId;
    const g = objectId === undefined ? undefined : this.built?.objects.get(objectId);
    this.mark.visible = !!g && !!g.parent?.visible;
    if (g) {
      const b = (g.userData.box as Box3).clone().expandByScalar(0.6);
      this.mark.matrix.compose(b.getCenter(new Vector3()), new Quaternion(), b.getSize(new Vector3())).premultiply(g.matrixWorld);
      this.mark.matrixWorldNeedsUpdate = true;
    }
    this.redraw();
  }

  /** Rückt das Objekt so weit wie nötig in die freien `width` Pixel links im Bild; ohne Objekt geht es dorthin zurück, wo die Ansicht vorher war. */
  reveal(objectId?: string, width = Infinity): void {
    this.resize(); // die Bühne kann im selben Schritt geschrumpft sein
    const g = objectId === undefined ? undefined : this.built?.objects.get(objectId), { target } = this.controls;
    // Hat inzwischen jemand selbst verschoben oder zurückgesetzt, gilt das
    if (this.revealed && !this.revealed.target.equals(target)) this.revealed = undefined;
    if (!g) {
      if (this.revealed) this.shiftView(this.revealed.by.clone().negate());
      this.revealed = undefined;
      return;
    }
    if (!g.parent?.visible) return;
    const cam = this.mode === "top" ? this.ortho : this.persp, { clientWidth, clientHeight: height } = this.host;
    const box = g.userData.box as Box3, by = this.revealed?.by ?? new Vector3();
    // In 3D ändert Verschieben die Perspektive etwas: der zweite Durchgang gleicht den Rest aus
    for (let i = 0; i < 2; i++) {
      cam.updateMatrixWorld();
      const seen = new Box3();
      for (let c = 0; c < 8; c++) {
        const p = new Vector3(c & 1 ? box.max.x : box.min.x, c & 2 ? box.max.y : box.min.y, c & 4 ? box.max.z : box.min.z).applyMatrix4(g.matrixWorld).project(cam);
        seen.expandByPoint(p.set(((p.x + 1) / 2) * clientWidth, ((1 - p.y) / 2) * height, 0));
      }
      const dx = shiftInto(seen.min.x, seen.max.x, Math.min(width, clientWidth)), dy = shiftInto(seen.min.y, seen.max.y, height);
      if (!dx && !dy) break;
      const perPixel = this.perPixel(box.getCenter(new Vector3()).applyMatrix4(g.matrixWorld));
      const step = new Vector3(-dx * perPixel, dy * perPixel, 0).applyQuaternion(cam.quaternion);
      this.shiftView(step);
      by.add(step);
    }
    if (by.lengthSq()) this.revealed = { by, target: target.clone() };
  }

  setDaylight(v: number): void {
    const dark = 1 - Math.min(1, Math.max(0, v));
    if (Math.abs(dark - this.dark) < 0.004 && dark !== 0 && dark !== 1 || dark === this.dark) return;
    this.dark = dark;
    this.paint();
  }

  /** Wo die Stelle auf dem Bildschirm die Ebene trifft, oder eine Fläche `height` darüber. */
  groundAt(clientX: number, clientY: number, levelId: string, height = 0): Point | undefined {
    const level = this.scenery?.levels.find((l) => l.id === levelId);
    return level && groundPoint(this.rayAt(clientX, clientY).ray, this.board, level.z + height);
  }

  /** Alle Objekte zählen, anders als beim Antippen auch die, die `pickable` ausnimmt. */
  objectAt(clientX: number, clientY: number, only?: (objectId: string) => boolean): string | undefined { return this.hitAt(clientX, clientY, only); }

  /**
   * Rückt ein Objekt beim Ziehen, ohne den Plan neu zu bauen; der nächste `setScenery` gilt wieder. Lichtschein und die Kanten
   * des Stelltischs liegen je Ebene in einem Stück und bleiben so lange stehen.
   */
  shiftObject(id: string, x: number, y: number, z: number): void {
    const g = this.built?.objects.get(id), level = g?.parent;
    if (!g || !level) return;
    const by = new Vector3(x - this.board.w / 2, z, y - this.board.d / 2).sub(g.position);
    if (!by.lengthSq()) return;
    g.position.add(by);
    g.updateMatrix();
    g.updateMatrixWorld(true);
    // Stämme, Kronen und Masten aller Objekte einer Ebene stehen gemeinsam in einem Bündel
    const m = new Matrix4(), step = new Matrix4().makeTranslation(by);
    for (const batch of level.children) {
      const ids = batch.userData.ids as string[] | undefined;
      if (!ids || !(batch instanceof InstancedMesh)) continue;
      ids.forEach((owner, i) => {
        if (owner !== id) return;
        batch.getMatrixAt(i, m);
        batch.setMatrixAt(i, m.premultiply(step));
        batch.instanceMatrix.needsUpdate = true;
        batch.boundingSphere = null; // sonst trifft Antippen nur, wo es vorher stand
      });
    }
    this.renderer.shadowMap.needsUpdate = true;
    this.select(this.selected);
  }

  setSketch(s?: Sketch): void {
    const level = this.scenery?.levels.find((l) => l.id === s?.levelId);
    this.line.visible = this.dots.visible = !!s && !!level;
    if (s && level) {
      const at = s.points.map(([x, y]) => new Vector3(x - this.board.w / 2, level.z + s.height + 0.9, y - this.board.d / 2));
      this.line.geometry.dispose();
      this.line.geometry = this.dots.geometry = new BufferGeometry().setFromPoints(s.closed && at[0] ? [...at, at[0]] : at);
    }
    this.redraw();
  }

  /** Solange ein Objekt gezogen wird, bleibt die Ansicht stehen. */
  setDragging(on: boolean): void { this.controls.enabled = !on; }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.lostTimer);
    document.removeEventListener("visibilitychange", this.onVisible);
    this.resizes.disconnect();
    this.controls.dispose();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("webglcontextlost", this.onLost);
    canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.built?.dispose();
    this.mark.geometry.dispose();
    this.mark.material.dispose();
    this.line.geometry.dispose();
    this.line.material.dispose();
    this.dots.material.dispose();
    this.signMaterial.map?.dispose();
    this.signMaterial.dispose();
    this.sun.dispose();
    this.renderer.dispose();
    if (!this.contextGone) this.renderer.forceContextLoss(); // sonst sammeln sich beim Wechsel zwischen Plan und Liste Kontexte an
    canvas.remove();
  }

  /** Größe gegenüber der Grundfläche des Entwurfs (300 × 150). */
  private scale(b = this.board) { return Math.max(b.w / 300, b.d / 150); }

  private resize() {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    const before = this.turn, pad = 16 * this.scale();
    this.turn = topTurn(before, { w: innerWidth, h: innerHeight }, { w, h });
    const { tall } = this.turn;
    const [a, b] = tall ? [this.board.d, this.board.w] : [this.board.w, this.board.d];
    const k = Math.max((a + pad) / w, (b + pad) / h) / 2;
    Object.assign(this.ortho, { left: -w * k, right: w * k, top: h * k, bottom: -h * k });
    this.ortho.updateProjectionMatrix();
    if (before && before.tall !== tall && this.mode === "top") this.resetCamera();
  }

  private resetCamera() {
    const c = this.controls, k = this.scale(), top = this.mode === "top";
    c.object = top ? this.ortho : this.persp;
    c.enableRotate = !top;
    c.mouseButtons.LEFT = top ? MOUSE.PAN : MOUSE.ROTATE;
    c.touches.ONE = top ? TOUCH.PAN : TOUCH.ROTATE;
    c.minDistance = top ? 0 : 40;
    c.maxDistance = top ? Infinity : 700 * k;
    if (top) {
      c.target.set(0, 0, 0);
      // Der kleine Versatz legt fest, was im Bild oben ist: hochkant die rechte Seite der Anlage
      this.ortho.position.set(this.turn?.tall ? -0.01 : 0, 1200, this.turn?.tall ? 0 : 0.01);
      this.ortho.zoom = 1;
      this.ortho.updateProjectionMatrix();
    } else {
      const { aspect } = this.persp, wide = aspect > 1.9, f = k * (aspect < 1 ? 1.9 : aspect < 1.5 ? 1.25 : wide ? 0.88 : 1);
      c.target.set(6 * k, 0, (wide ? 16 : 6) * k);
      this.persp.position.set(-85 * f, 175 * f, 275 * f);
    }
    c.update();
    this.redraw();
  }

  private shiftView(by: Vector3) {
    this.controls.target.add(by);
    this.controls.object.position.add(by);
    this.controls.update();
    this.redraw();
  }

  /** Zentimeter je Bildpunkt an dieser Stelle. */
  private perPixel(at: Vector3): number {
    const height = this.host.clientHeight || 1;
    if (this.mode === "top") return (this.ortho.top - this.ortho.bottom) / this.ortho.zoom / height;
    return (2 * Math.tan((this.persp.fov * Math.PI) / 360) * -at.clone().applyMatrix4(this.persp.matrixWorldInverse).z) / height;
  }

  private showLevels() {
    for (const [id, g] of this.built?.levels ?? []) g.visible = !this.hidden.has(id);
    this.renderer.shadowMap.needsUpdate = true;
    this.select(this.selected);
    this.paint();
  }

  private viewOf = (l: Light): LightView[] => {
    const v = this.lights[l.id];
    return v ? [{ ...v, color: v.color ?? l.color }] : [];
  };

  private paint() {
    const b = this.built;
    if (!b) return;
    const { look, dark } = this, top = this.mode === "top", c = new Color();
    b.palette.apply(look);
    for (const e of b.edges) e.visible = look === "pult";
    for (const { lights, mesh, glows } of b.allPanes) {
      const light = paneLight(lights.flatMap(this.viewOf)), lit = typeof light === "object";
      paneColor(mesh.material.color, look, dark, light);
      for (const g of glows) g.set(lit ? c.set(light.color) : c, lit ? g.strength * glowOpacity(look, dark, light.bri) : 0);
    }
    for (const g of b.roofGlow) g.visible = top;
    if (top) for (const { lights, glow } of b.roofs) {
      const lit = lights.map((l) => paneLight(this.viewOf(l))).filter((l) => typeof l === "object");
      glow.set(c.set(lit[0]?.color ?? "#000000"), lit.length ? 0.35 + (0.5 * lit.length) / lights.length : 0);
    }
    this.placeSigns(b);
    const air = atmosphere(look, dark, top || this.hidden.size > 0);
    this.scene.background = air.background;
    this.hemi.color.copy(air.sky);
    this.hemi.groundColor.copy(air.ground);
    this.hemi.intensity = air.skyIntensity;
    this.sun.color.copy(air.sun);
    this.sun.intensity = air.sunIntensity;
    this.redraw();
  }

  private placeSigns(b: Built) {
    this.signs.clear();
    const lost = new Set(this.scenery!.lights.filter((l) => { const v = this.lights[l.id]; return v && isLost(v); }).map((l) => l.objectId));
    for (const id of lost) {
      const g = b.objects.get(id);
      if (!g?.parent?.visible) continue;
      const box = g.userData.box as Box3, s = new Sprite(this.signMaterial);
      s.position.set((box.min.x + box.max.x) / 2, box.max.y + 1, (box.min.z + box.max.z) / 2).applyMatrix4(g.matrixWorld);
      s.center.set(0.5, this.mode === "top" ? 0.5 : 0);
      s.renderOrder = 10;
      s.userData.objectId = id;
      this.signs.add(s);
    }
  }

  private redraw = () => {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.draw());
  };

  private draw() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.contextGone) return;
    const top = this.mode === "top", cam = top ? this.ortho : this.persp;
    // Nah und fern der Entfernung anpassen, sonst flimmern Fenster auf großen Anlagen
    const far = this.persp.position.distanceTo(this.controls.target);
    this.persp.near = Math.max(1, far / 40);
    this.persp.far = far + 1000 + 700 * this.scale();
    this.persp.updateProjectionMatrix();
    cam.updateMatrixWorld();
    for (const s of this.signs.children) s.scale.setScalar(Math.max(0.01, (top ? SIGN_TOP_PX : SIGN_PX) * this.perPixel(s.position)));
    this.renderer.render(this.scene, cam);
  }

  private rayAt(clientX: number, clientY: number): Raycaster {
    const b = this.renderer.domElement.getBoundingClientRect(), ray = new Raycaster();
    const cam = this.mode === "top" ? this.ortho : this.persp;
    cam.updateMatrixWorld();
    ray.setFromCamera(new Vector2(((clientX - b.left) / b.width) * 2 - 1, 1 - ((clientY - b.top) / b.height) * 2), cam);
    return ray;
  }

  private hitAt(clientX: number, clientY: number, pickable?: (id: string) => boolean): string | undefined {
    if (!this.built) return undefined;
    const ray = this.rayAt(clientX, clientY);
    // Das Warnzeichen steht vor allem anderen und meint sein Haus
    const sign = ray.intersectObjects(this.signs.children)[0]?.object.userData.objectId as string | undefined;
    return sign ?? pickObject(this.built, ray, pickable);
  }

  private onDown = (e: PointerEvent) => { this.down = e.isPrimary && e.button === 0 ? { id: e.pointerId, x: e.clientX, y: e.clientY } : undefined; };
  private onCancel = () => { this.down = undefined; };
  private onUp = (e: PointerEvent) => {
    const { down } = this;
    this.down = undefined;
    if (!down || down.id !== e.pointerId || !this.controls.enabled || Math.hypot(e.clientX - down.x, e.clientY - down.y) > TAP_PX) return;
    this.o.pick(this.hitAt(e.clientX, e.clientY, this.o.pickable), e);
  };

  private onLost = (e: Event) => { e.preventDefault(); this.contextGone = true; this.awaitContext(); };
  private onRestored = () => {
    this.contextGone = false;
    clearTimeout(this.lostTimer);
    this.renderer.shadowMap.needsUpdate = true;
    this.redraw();
  };

  /** Im Hintergrund gibt der Browser die Grafik nicht zurück: Die Frist läuft erst, wenn die Seite wieder zu sehen ist. */
  private awaitContext() {
    clearTimeout(this.lostTimer);
    if (document.hidden) document.addEventListener("visibilitychange", this.onVisible, { once: true });
    else this.lostTimer = setTimeout(() => { if (document.hidden) this.awaitContext(); else this.o.lost(); }, LOST_MS);
  }
  private onVisible = () => { if (this.contextGone) this.awaitContext(); };
}
