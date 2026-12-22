import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
const $ = (s) => document.querySelector(s);
const view = $("#view");
const R = new T.WebGLRenderer({ antialias: true, powerPreference: "low-power" });
R.setPixelRatio(Math.min(devicePixelRatio, 2));
R.shadowMap.enabled = true; R.shadowMap.type = T.PCFShadowMap;
view.appendChild(R.domElement);
const S = new T.Scene();
const persp = new T.PerspectiveCamera(38, 1, 5, 2000), ortho = new T.OrthographicCamera(-1, 1, 1, -1, 1, 2000);
let cam = persp;
const C = new OrbitControls(persp, R.domElement);
C.maxPolarAngle = 1.45; C.minDistance = 60; C.maxDistance = 700; C.enableDamping = false;
const hemi = new T.HemisphereLight(0xffffff, 0x556655, 1), sun = new T.DirectionalLight(0xffffff, 2);
sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -200, right: 200, top: 140, bottom: -140, near: 10, far: 700 }); sun.shadow.bias = -0.0008; sun.shadow.normalBias = 0.4;
S.add(hemi, sun);

/* ---- Farbwelten ---- */
const LOOK = {
  mini: { board: "#7d6a55", grass: "#7fa564", hill: "#6f9857", rock: "#9a9184", street: "#8c8f93", ballast: "#8a7f73", rail: "#4b4038", wall: "#e9dcc3", wall2: "#d9a98b", wall3: "#b9c6cc", roof: "#a4503a", roof2: "#5d646c", trunk: "#6b4d35", tree: "#4f7f45", pole: "#3b4248", glass: "#5a6a75", edge: 0 },
  weiss: { board: "#c9c4bb", grass: "#f1efea", hill: "#e8e5de", rock: "#dcd8cf", street: "#d6d3cc", ballast: "#c4bfb5", rail: "#8d877c", wall: "#ffffff", wall2: "#ffffff", wall3: "#ffffff", roof: "#dedad2", roof2: "#dedad2", trunk: "#cfcac0", tree: "#dfe5d8", pole: "#aaa59b", glass: "#b4bcc2", edge: 0 },
  pult: { board: "#1d2d3b", grass: "#162330", hill: "#1b2b39", rock: "#1b2b39", street: "#223443", ballast: "#c4d0da", rail: "#c4d0da", wall: "#25384a", wall2: "#25384a", wall3: "#25384a", roof: "#2f465a", roof2: "#2f465a", trunk: "#22405a", tree: "#1f3a3c", pole: "#8fa1b0", glass: "#0d151c", edge: 1 },
};
let look = "mini";
const mats = {}, M = (r) => (mats[r] ??= new T.MeshStandardMaterial({ roughness: 0.95, flatShading: true }));
const edgeMat = new T.LineBasicMaterial({ color: "#6f8ba3", transparent: true, opacity: 0.7 });
const edges = [], upper = new T.Group(), lower = new T.Group(); S.add(upper, lower);
function mesh(geo, role, parent, x = 0, y = 0, z = 0, line = true) {
  const m = new T.Mesh(geo, M(role)); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; parent.add(m);
  if (line) { const e = new T.LineSegments(new T.EdgesGeometry(geo, 25), edgeMat); m.add(e); edges.push(e); }
  return m;
}
const box = (w, h, d) => new T.BoxGeometry(w, h, d);

/* ---- Grundfläche, Gelände, Gleise (Maße in cm) ---- */
const W = 300, D = 150;
mesh(box(W, 4, D), "board", upper, 0, -2.4, 0); mesh(box(W, 0.4, D), "grass", upper, 0, -0.2, 0);
function step(pts, h, y, role) {
  const s = new T.Shape([new T.Vector2(-150, 75), ...new T.SplineCurve(pts.slice(1, -1).map(([x, z]) => new T.Vector2(x, -z))).getPoints(50)].map((p) => p.set(Math.max(-150, p.x), Math.min(75, p.y))));
  const g = new T.ExtrudeGeometry(s, { depth: h, bevelEnabled: false }); g.rotateX(-Math.PI / 2); mesh(g, role, upper, 0, y, 0);
}
step([[-150, -75], [-20, -75], [-28, -48], [-70, -34], [-110, -28], [-150, -26], [-150, -75]], 7, 0, "hill");
step([[-150, -75], [-46, -75], [-56, -56], [-96, -44], [-150, -40], [-150, -75]], 7, 7, "hill");
step([[-150, -75], [-92, -75], [-100, -62], [-128, -55], [-150, -54], [-150, -75]], 6, 14, "hill");
mesh(box(170, 0.3, 11), "street", upper, 25, 0.1, -8, false); mesh(box(11, 0.3, 58), "street", upper, 62, 0.12, -40, false);
function track(pts, closed, parent, y) {
  const c = new T.CatmullRomCurve3(pts.map(([x, z]) => new T.Vector3(x, y, z)), closed, "catmullrom", 0.5), n = 220;
  const strip = (off, w, h, role) => {
    const p = [], idx = [];
    for (let i = 0; i <= n; i++) {
      const a = c.getPointAt(i / n), t = c.getTangentAt(i / n), nx = -t.z, nz = t.x;
      p.push(a.x + nx * (off - w / 2), a.y + h, a.z + nz * (off - w / 2), a.x + nx * (off + w / 2), a.y + h, a.z + nz * (off + w / 2));
      if (i < n) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    const g = new T.BufferGeometry(); g.setAttribute("position", new T.Float32BufferAttribute(p, 3)); g.setIndex(idx); g.computeVertexNormals();
    const m = mesh(g, role, parent, 0, 0, 0, false); m.castShadow = false; m.material.side = T.DoubleSide;
  };
  strip(0, 4.4, 0.35, "ballast"); strip(-0.85, 0.35, 0.8, "rail"); strip(0.85, 0.35, 0.8, "rail");
}
const oval = (l, r, t, b) => { const p = [], q = (b - t) / 2, m = (b + t) / 2; for (let i = 0; i <= 8; i++) p.push([l + q + ((r - l - 2 * q) * i) / 8, b]); for (let i = 1; i < 8; i++) { const a = Math.PI / 2 - (i * Math.PI) / 8; p.push([r - q + Math.cos(a) * q, m + Math.sin(a) * q]); } for (let i = 0; i <= 8; i++) p.push([r - q - ((r - l - 2 * q) * i) / 8, t]); for (let i = 1; i < 8; i++) { const a = -Math.PI / 2 - (i * Math.PI) / 8; p.push([l + q + Math.cos(a) * q, m + Math.sin(a) * q]); } return p; };
track(oval(-142, 142, 14, 66), true, upper, 0.1); 
track([[-110, 59], [-80, 58.5], [-55, 53], [0, 52], [55, 53], [80, 58.5], [110, 59]].map(([x, z]) => [x, z + 0]), false, upper, 0.12);
mesh(box(W - 20, 2, D - 20), "board", lower, 0, -26, 0);
for (let i = 0; i < 5; i++) track([[-125, -40 + i * 14], [0, -40 + i * 14], [125, -40 + i * 14]], false, lower, -24.9);

/* ---- Objekte ---- */
const items = [];
const glowTex = (() => { const c = document.createElement("canvas"); c.width = c.height = 64; const g = c.getContext("2d"), r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, "rgba(255,255,255,1)"); r.addColorStop(0.35, "rgba(255,255,255,.35)"); r.addColorStop(1, "rgba(255,255,255,0)"); g.fillStyle = r; g.fillRect(0, 0, 64, 64); return new T.CanvasTexture(c); })();
const pool = (size) => { const m = new T.Mesh(new T.PlaneGeometry(size, size), new T.MeshBasicMaterial({ map: glowTex, transparent: true, blending: T.AdditiveBlending, depthWrite: false })); m.rotation.x = -Math.PI / 2; return m; };
const halo = (size) => { const s = new T.Sprite(new T.SpriteMaterial({ map: glowTex, transparent: true, blending: T.AdditiveBlending, depthWrite: false })); s.scale.setScalar(size); return s; };
function item(name, kind, rooms, link) { const o = { name, kind, link, g: new T.Group(), rooms: rooms.map((n) => ({ name: n, on: false, b: 80, warm: "#ffc46b", surf: [], glow: [] })) }; o.g.userData.item = o; upper.add(o.g); items.push(o); return o; }
function pane(room, g, w, h, x, y, z, ry) {
  const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial()); m.position.set(x, y, z); m.rotation.y = ry; g.add(m); room.surf.push(m);
  const s = halo(Math.max(w, h) * 2.6); s.position.set(x + Math.sin(ry) * 0.6, y, z + Math.cos(ry) * 0.6); g.add(s); room.glow.push([s, 0.38]);
}
function house(name, x, z, y, w, d, floors, rot, wall, roof, rooms, link) {
  const o = item(name, "Haus", rooms, link), g = o.g, h = floors * 4.2 + 0.8; g.position.set(x, y, z); g.rotation.y = rot;
  mesh(box(w, h, d), wall, g, 0, h / 2, 0);
  const rh = d * 0.42, sh = new T.Shape(); sh.moveTo(-d / 2 - 0.9, 0); sh.lineTo(0, rh); sh.lineTo(d / 2 + 0.9, 0); sh.closePath();
  const rg = new T.ExtrudeGeometry(sh, { depth: w + 1.4, bevelEnabled: false }); rg.translate(0, 0, -(w + 1.4) / 2); rg.rotateY(Math.PI / 2); mesh(rg, roof, g, 0, h, 0);
  mesh(box(1.4, 4, 1.4), roof, g, w * 0.25, h + rh * 0.8, -d * 0.12);
  o.rooms.forEach((r, i) => {
    const f = Math.floor(i / 2), left = i % 2 === 0, solo = i === rooms.length - 1 && left, wy = f * 4.2 + 2.9;
    const n = Math.max(1, Math.round((solo ? w : w / 2) / 4.4)), x0 = solo ? -w / 2 : left ? -w / 2 : 0, span = solo ? w : w / 2;
    for (let k = 0; k < n; k++) { const wx = x0 + (span * (k + 0.5)) / n; pane(r, g, 1.7, 2.3, wx, wy, d / 2 + 0.06, 0); pane(r, g, 1.7, 2.3, wx, wy, -d / 2 - 0.06, Math.PI); }
    if (left) pane(r, g, 1.7, 2.3, -w / 2 - 0.06, wy, 0, -Math.PI / 2); if (!left || solo) pane(r, g, 1.7, 2.3, w / 2 + 0.06, wy, 0, Math.PI / 2);
  });
  { const p = pool(Math.max(w, d) * 2.5); p.position.set(0, 0.6, 0); g.add(p); o.pool = p; } o.top = h + rh + 3; return o;
}
house("Bahnhof", 0, 2 + 24, 0, 34, 11, 2, 0, "wall", "roof", ["Schalterhalle", "Gaststätte", "Dienstwohnung", "Büro"], "WLED „Bahnhof“, LED 1–4");
house("Gasthof Krone", -32, -21, 0, 15, 11, 3, 0, "wall2", "roof", ["Gaststube", "Küche", "Zimmer 1", "Zimmer 2", "Dachzimmer"], "WLED „Stadt“, LED 1–5");
house("Bäckerei", -10, -21, 0, 12, 10, 2, 0, "wall", "roof2", ["Laden", "Backstube", "Wohnung"], "WLED „Stadt“, LED 6–8");
house("Wohnhaus Nr. 5", 10, -21, 0, 12, 10, 3, 0, "wall3", "roof", ["Flur", "Küche", "Wohnzimmer", "Schlafzimmer", "Kinderzimmer"], "WLED „Stadt“, LED 9–13");
house("Rathaus", 36, -24, 0, 20, 13, 3, 0, "wall", "roof2", ["Eingang", "Bürgerbüro", "Sitzungssaal", "Amtszimmer", "Archiv"], "WLED „Stadt“, LED 14–18");
house("Werkstatt", 92, -26, 0, 24, 14, 1, 0, "wall3", "roof2", ["Halle", "Büro"], "Z21, Schaltdecoder Adresse 41");
house("Berghof", -108, -50, 14, 14, 10, 2, 0.25, "wall2", "roof", ["Stube", "Küche", "Kammer"], "WLED „Berg“, LED 1–3");
house("Forsthaus", -56, -50, 7, 11, 9, 1, -0.2, "wall", "roof2", ["Stube", "Diele"], "WLED „Berg“, LED 4–5");
{ const o = item("Kirche", "Haus", ["Kirchenschiff", "Turm"], "WLED „Stadt“, LED 19–20"), g = o.g; g.position.set(88, 0, -56); mesh(box(22, 9, 10), "wall", g, 4, 4.5, 0);
  const sh = new T.Shape(); sh.moveTo(-5.8, 0); sh.lineTo(0, 6.5); sh.lineTo(5.8, 0); sh.closePath(); const rg = new T.ExtrudeGeometry(sh, { depth: 23, bevelEnabled: false }); rg.translate(0, 0, -11.5); rg.rotateY(Math.PI / 2); mesh(rg, "roof", g, 4, 9, 0);
  mesh(box(7.5, 21, 7.5), "wall", g, -9, 10.5, 0); const cg = new T.ConeGeometry(6, 13, 4); cg.rotateY(Math.PI / 4); mesh(cg, "roof2", g, -9, 27.5, 0);
  for (const s of [1, -1]) { for (let i = 0; i < 4; i++) pane(o.rooms[0], g, 1.7, 5, -1 + i * 4.6, 5, s * 5.06, s > 0 ? 0 : Math.PI); pane(o.rooms[1], g, 2, 3, -9, 17, s * 3.82, s > 0 ? 0 : Math.PI); pane(o.rooms[1], g, 2, 3, -9 + s * 3.82, 17, 0, (s * Math.PI) / 2); } o.top = 36; }
function lamps(name, pts, h, link) { const o = item(name, "Lampengruppe", ["Alle Leuchten"], link), r = o.rooms[0];
  for (const [x, z] of pts) { mesh(new T.CylinderGeometry(0.28, 0.36, h, 6), "pole", o.g, x, h / 2, z, false); const b = new T.Mesh(new T.SphereGeometry(0.95, 12, 8), new T.MeshBasicMaterial()); b.position.set(x, h + 0.6, z); o.g.add(b); r.surf.push(b);
    const p = pool(24); p.position.set(x, 0.55, z); o.g.add(p); r.glow.push([p, 0.55]); const s = halo(7); s.position.copy(b.position); o.g.add(s); r.glow.push([s, 0.7]); const hit = new T.Mesh(new T.CylinderGeometry(3, 3, h + 3, 6), new T.MeshBasicMaterial({ visible: false })); hit.position.set(x, h / 2, z); o.g.add(hit); } o.top = h + 4; return o; }
lamps("Straßenlaternen", [-48, -22, 0, 23, 50, 78, 104].map((x) => [x, -14.5]), 7, "WLED „Straße“, LED 1–7");
{ const p = mesh(box(100, 1.6, 6), "street", upper, 0, 0.9, 46.4); p.material = M("street"); }
lamps("Bahnsteiglicht", [-42, -21, 0, 21, 42].map((x) => [x, 46.4]), 8, "WLED „Bahnhof“, LED 5–9");
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const tree = (x, z, y) => { const h = 7 + rnd() * 6; mesh(new T.CylinderGeometry(0.4, 0.5, 3, 5), "trunk", upper, x, y + 1.5, z, false); mesh(new T.ConeGeometry(2.6 + rnd(), h, 7), "tree", upper, x, y + 2.4 + h / 2, z, false); };
for (const [x, z, y] of [[-140, -66, 20], [-128, -68, 20], [-116, -69, 20], [-134, -60, 20], [-88, -66, 14], [-76, -68, 14], [-66, -70, 14], [-84, -57, 14], [-40, -66, 7], [-34, -58, 7], [-46, -58, 7], [-122, -33, 7], [-98, -36, 7], [-80, -40, 7], [-8, -58, 0], [2, -64, 0], [12, -54, 0], [24, -62, 0], [34, -56, 0], [44, -66, 0], [122, -60, 0], [132, -48, 0], [126, -30, 0], [138, -66, 0], [112, -68, 0], [-90, 38, 0], [-80, 42, 0], [-96, 44, 0], [86, 36, 0], [96, 42, 0], [78, 40, 0], [-130, -14, 0], [-112, -10, 0], [-94, -16, 0], [-76, -12, 0], [130, -8, 0]]) tree(x, z, y);

/* ---- Licht, Szenen, Uhr ---- */
let dark = 0, minutes = 14 * 60, scene = "Tag", sel = null, playing = null;
const RULES = [[6 * 60 + 30, "Tag"], [18 * 60 + 30, "Abend"], [22 * 60 + 30, "Nacht"]];
const off = new T.Color(), cc = new T.Color();
function paint() {
  const L = LOOK[look]; for (const r in mats) mats[r].color.set(L[r]); edges.forEach((e) => (e.visible = !!L.edge)); off.set(L.glass);
  for (const o of items) for (const r of o.rooms) { const k = r.on ? 0.35 + (0.65 * r.b) / 100 : 0; r.surf.forEach((m) => m.material.color.copy(off).multiplyScalar(1 - dark * 0.75).lerp(cc.set(r.warm), k)); r.glow.forEach(([g, a]) => { g.visible = r.on; g.material.color.set(r.warm); g.material.opacity = a * (r.b / 100) * (look === "pult" ? 0.9 : 0.12 + 0.88 * dark); }); }
  const d = look === "pult" ? 0.35 : Math.min(dark, mode === "2d" || !upperSolid ? 0.6 : 0.9), bg = look === "pult" ? new T.Color("#0d151c") : new T.Color(look === "weiss" ? "#dfe3e6" : "#c9d9e4").lerp(new T.Color("#101c2e"), Math.min(1, d * 1.35));
  S.background = bg; hemi.intensity = 1.5 - 1.2 * d; hemi.color.set("#ffffff").lerp(new T.Color("#7f9bd0"), d); hemi.groundColor.set("#8a8f86").lerp(new T.Color("#1a2438"), d);
  sun.intensity = 2.3 - 2.0 * d; sun.color.set("#fff4e2").lerp(new T.Color("#8fb0ff"), d); const a = ((minutes / 60 - 6) / 12) * Math.PI; const up = Math.max(0.5, Math.sin(a)); sun.position.set(look === "pult" || dark > 0.7 ? -140 : -Math.cos(a) * 200, 230 * up, 150);
  $("#clock").textContent = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(Math.floor(minutes % 60)).padStart(2, "0")}`; $("#time").value = minutes;
  document.querySelectorAll("[data-scene]").forEach((b) => b.classList.toggle("active", b.dataset.scene === scene)); pools(); panel(); render();
}
function pools() { for (const o of items) if (o.pool) { const n = o.rooms.filter((r) => r.on).length; o.pool.visible = n > 0 && mode === "2d"; o.pool.material.color.set("#ffc46b"); o.pool.material.opacity = 0.35 + (0.5 * n) / o.rooms.length; o.pool.material.depthTest = false; o.pool.renderOrder = 5; } }
function darkness(m) { const h = m / 60; if (h < 5.5 || h >= 20.5) return 1; if (h < 7.5) return 1 - (h - 5.5) / 2; if (h < 17.5) return 0; return (h - 17.5) / 3; }
function apply(n) {
  scene = n;
  items.forEach((o, i) => o.rooms.forEach((r, j) => { const lamp = o.kind !== "Haus"; r.on = n === "Tag" || n === "Alles aus" ? false : n === "Abend" ? lamp || (i * 3 + j * 5) % 4 !== 0 : lamp || (i * 5 + j * 3) % 7 === 0; r.b = n === "Nacht" ? (lamp ? 45 : 55) : 85; }));
}
function setTime(m, rules = true) { const prev = minutes; minutes = ((m % 1440) + 1440) % 1440; dark = darkness(minutes); if (rules) { const at = (x) => { let s = "Nacht"; for (const [t, n] of RULES) if (x >= t) s = n; return s; }; if (at(prev) !== at(minutes)) { apply(at(minutes)); toast(`Automatik: Szene „${scene}“ um ${RULES.find((r) => r[1] === scene)[0] / 60 | 0}:30 gestartet`); } } paint(); }
let tt; function toast(t) { const e = $("#toast"); e.textContent = t; e.classList.add("show"); clearTimeout(tt); tt = setTimeout(() => e.classList.remove("show"), 2600); }

/* ---- Auswahl ---- */
const mark = new T.Box3Helper(new T.Box3(), "#ffb81c"); mark.visible = false; S.add(mark);
function select(o) { sel = o; mark.visible = !!o; if (o) { mark.box.makeEmpty(); const inv = S.matrixWorld.clone().invert(), t = new T.Box3(); S.updateMatrixWorld(); o.g.traverse((m) => { if (m.isMesh && !m.material.map) { m.geometry.computeBoundingBox(); mark.box.union(t.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld).applyMatrix4(inv)); } }); mark.box.expandByScalar(0.6); } paint(); }
function panel() {
  const p = $("#panel"); p.classList.toggle("open", !!sel); if (!sel) return; const on = sel.rooms.filter((r) => r.on).length;
  p.innerHTML = `<div class="ph"><div><b></b><small></small></div><button id="x" aria-label="Schließen">✕</button></div><button class="all ${on ? "active" : ""}" id="all">${on ? "Alles ausschalten" : "Alles einschalten"}</button><div id="rs"></div><p class="hint"></p>`;
  p.querySelector("b").textContent = sel.name; p.querySelector("small").textContent = `${sel.kind} · ${on} von ${sel.rooms.length} an`; p.querySelector(".hint").textContent = "Angeschlossen an: " + sel.link;
  $("#x").onclick = () => select(null); $("#all").onclick = () => { sel.rooms.forEach((r) => (r.on = !on)); scene = ""; paint(); };
  sel.rooms.forEach((r) => { const d = document.createElement("div"); d.className = "room"; d.innerHTML = `<button class="${r.on ? "active" : ""}"><i style="background:${r.on ? r.warm : "transparent"}"></i><span></span><em>${r.on ? "an" : "aus"}</em></button>${sel.link.startsWith("WLED") ? `<input type="range" min="5" max="100" value="${r.b}" aria-label="Helligkeit" ${r.on ? "" : "disabled"}>` : ""}`; d.querySelector("span").textContent = r.name; d.querySelector("button").onclick = () => { r.on = !r.on; scene = ""; paint(); }; const s = d.querySelector("input"); if (s) { s.oninput = () => { r.b = +s.value; const save = panel; light(r); }; } $("#rs").append(d); });
}
function light(r) { const k = 0.35 + (0.65 * r.b) / 100; r.surf.forEach((m) => m.material.color.copy(off).multiplyScalar(1 - dark * 0.75).lerp(cc.set(r.warm), k)); r.glow.forEach(([g, a]) => (g.material.opacity = a * (r.b / 100) * (look === "pult" ? 0.9 : 0.12 + 0.88 * dark))); render(); }
let down; const ray = new T.Raycaster();
R.domElement.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
R.domElement.addEventListener("pointerup", (e) => { if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 7) return; const b = R.domElement.getBoundingClientRect(); ray.setFromCamera(new T.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2), cam); if (!upperSolid) return; for (const h of ray.intersectObjects(items.map((i) => i.g), true)) { if (h.object.isLine || h.object.isLineSegments || h.object.isSprite || h.object.material.map) continue; let o = h.object; while (o && !o.userData.item) o = o.parent; if (o) return select(o.userData.item); } select(null); });

/* ---- Ansicht ---- */
let upperSolid = true, mode = "3d", queued = false;
function render() { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; R.render(S, cam); }); }
C.addEventListener("change", render);
function size() { const w = view.clientWidth, h = view.clientHeight; R.setSize(w, h); persp.aspect = w / h; persp.updateProjectionMatrix(); const tall = mode === "2d" && h > w; S.rotation.y = tall ? Math.PI / 2 : 0; const [a, b] = tall ? [D, W] : [W, D], k = Math.max((a + 16) / w, (b + 16) / h) / 2; Object.assign(ortho, { left: -w * k, right: w * k, top: h * k, bottom: -h * k }); ortho.updateProjectionMatrix(); render(); }
function setMode(m) { mode = m; cam = m === "3d" ? persp : ortho; C.object = cam; C.enableRotate = m === "3d"; size(); C.target.set(m === "3d" ? 6 : 0, 0, m === "3d" ? 6 : 0); if (m === "3d") { const f = persp.aspect < 1 ? 1.9 : persp.aspect < 1.5 ? 1.25 : 1; persp.position.set(-85 * f, 175 * f, 275 * f); } else { ortho.position.set(0, 400, 0.01); ortho.zoom = 1; ortho.updateProjectionMatrix(); }
  C.mouseButtons.LEFT = m === "3d" ? T.MOUSE.ROTATE : T.MOUSE.PAN; C.touches.ONE = m === "3d" ? T.TOUCH.ROTATE : T.TOUCH.PAN; C.update(); document.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mode === m)); if (items.length) paint(); }
document.querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
document.querySelectorAll("[data-look]").forEach((b) => (b.onclick = () => { look = b.dataset.look; document.querySelectorAll("[data-look]").forEach((x) => x.classList.toggle("active", x === b)); paint(); }));
document.querySelectorAll("[data-scene]").forEach((b) => (b.onclick = () => { apply(b.dataset.scene); const t = { Tag: 14, Abend: 19.5, Nacht: 23.5 }[scene]; if (t) setTime(t * 60, false); else paint(); }));
$("#level").onclick = () => { upperSolid = !upperSolid; upper.visible = upperSolid; select(null); $("#level").textContent = upperSolid ? "Ebene: oben" : "Ebene: unten"; render(); };
$("#time").oninput = (e) => setTime(+e.target.value);
$("#play").onclick = () => { if (playing) { clearInterval(playing); playing = null; } else playing = setInterval(() => setTime(minutes + 4), 60); $("#play").textContent = playing ? "Uhr anhalten" : "Uhr laufen lassen"; $("#play").classList.toggle("active", !!playing); };
new ResizeObserver(size).observe(view); size(); setMode(innerWidth < 620 ? "2d" : "3d"); apply("Abend"); setTime(19.5 * 60, false);
window.__t = { items, select, paint };
