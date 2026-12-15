import { core, type Buffers, type PolyMesh } from "./core";
import { DEG, eulerToMat3, applyMat3, trs, type Vec3 } from "./math";

// ------------------------------------------------------------------ types
export type ModType = "subsurf" | "mirror" | "array" | "displace" | "twist" | "smooth";

export interface ParamDef {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  int?: boolean;
  options?: string[];
}

export const MOD_DEFS: Record<ModType, { label: string; icon: string; params: ParamDef[] }> = {
  subsurf: {
    label: "Subdivision Surface",
    icon: "◍",
    params: [{ key: "levels", label: "Levels", min: 0, max: 5, step: 0.05, def: 2, int: true }],
  },
  mirror: {
    label: "Mirror",
    icon: "◫",
    params: [
      { key: "axis", label: "Axis", min: 0, max: 2, step: 1, def: 0, int: true, options: ["X", "Y", "Z"] },
      { key: "merge", label: "Merge", min: 0, max: 1, step: 0.0005, def: 0.001 },
    ],
  },
  array: {
    label: "Array",
    icon: "▦",
    params: [
      { key: "count", label: "Count", min: 1, max: 64, step: 0.08, def: 3, int: true },
      { key: "rx", label: "Offset X", min: -10, max: 10, step: 0.01, def: 1.2 },
      { key: "ry", label: "Offset Y", min: -10, max: 10, step: 0.01, def: 0 },
      { key: "rz", label: "Offset Z", min: -10, max: 10, step: 0.01, def: 0 },
    ],
  },
  displace: {
    label: "Displace (noise)",
    icon: "≈",
    params: [
      { key: "strength", label: "Strength", min: -5, max: 5, step: 0.01, def: 0.3 },
      { key: "scale", label: "Scale", min: 0.05, max: 20, step: 0.02, def: 1.5 },
      { key: "offset", label: "Seed", min: 0, max: 100, step: 0.05, def: 0 },
    ],
  },
  twist: {
    label: "Twist",
    icon: "↻",
    params: [
      { key: "axis", label: "Axis", min: 0, max: 2, step: 1, def: 2, int: true, options: ["X", "Y", "Z"] },
      { key: "angle", label: "Angle", min: -720, max: 720, step: 1, def: 90 },
    ],
  },
  smooth: {
    label: "Smooth",
    icon: "◌",
    params: [
      { key: "iterations", label: "Repeat", min: 0, max: 50, step: 0.1, def: 3, int: true },
      { key: "factor", label: "Factor", min: 0, max: 1, step: 0.005, def: 0.5 },
    ],
  },
};

export interface Modifier {
  id: number;
  type: ModType;
  enabled: boolean;
  params: Record<string, number>;
}
export interface Material {
  color: Vec3; // sRGB 0..1
  roughness: number;
  metallic: number;
  emission: number;
}
export interface LightData {
  kind: "point" | "sun";
  color: Vec3;
  power: number; // point: Watts, sun: strength
  radius: number; // point: metres, sun: angle in degrees
}
export interface SceneObject {
  id: number;
  name: string;
  kind: "mesh" | "light";
  mesh: PolyMesh | null;
  loc: Vec3;
  rot: Vec3; // degrees, XYZ euler
  scale: Vec3;
  material: Material;
  modifiers: Modifier[];
  smooth: boolean;
  smoothAngle: number;
  visible: boolean;
  light?: LightData;
}
export interface World {
  top: Vec3;
  horizon: Vec3;
  ground: Vec3;
  strength: number;
}
export interface RenderSettings {
  samples: number;
  width: number;
  height: number;
  bounces: number;
  exposure: number;
}
export interface SceneState {
  objects: SceneObject[];
  selection: number[];
  active: number | null;
  world: World;
  render: RenderSettings;
}

export type PrimKind = "cube" | "plane" | "grid" | "sphere" | "ico" | "cylinder" | "cone" | "torus";

// ------------------------------------------------------------------ mesh ids + evaluation
let meshCounter = 1;
const meshIds = new WeakMap<PolyMesh, number>();
export function meshId(m: PolyMesh): number {
  let id = meshIds.get(m);
  if (!id) meshIds.set(m, (id = meshCounter++));
  return id;
}

export interface Evaluated {
  key: string;
  mesh: PolyMesh;
  buf: Buffers;
  bmin: Vec3;
  bmax: Vec3;
  verts: number;
  faces: number;
  tris: number;
}
const evalCache = new Map<number, Evaluated>();

export function objectKey(o: SceneObject): string {
  if (!o.mesh) return "";
  return `${meshId(o.mesh)}|${o.smooth ? 1 : 0}|${o.smoothAngle}|${o.modifiers
    .filter((m) => m.enabled)
    .map((m) => m.type + JSON.stringify(m.params))
    .join(";")}`;
}

export function evaluateMesh(base: PolyMesh, mods: Modifier[]): PolyMesh {
  let m = base;
  for (const mod of mods) if (mod.enabled) m = core().modifier(m, mod.type, mod.params);
  return m;
}

export function evaluate(o: SceneObject): Evaluated | null {
  if (!o.mesh) return null;
  const key = objectKey(o);
  const hit = evalCache.get(o.id);
  if (hit && hit.key === key) return hit;
  const mesh = evaluateMesh(o.mesh, o.modifiers);
  const buf = core().buffers(mesh, o.smooth, o.smoothAngle);
  const bmin: Vec3 = [Infinity, Infinity, Infinity];
  const bmax: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.pos.length; i += 3)
    for (let k = 0; k < 3; k++) {
      bmin[k] = Math.min(bmin[k], mesh.pos[i + k]);
      bmax[k] = Math.max(bmax[k], mesh.pos[i + k]);
    }
  let tris = 0;
  for (let i = 0; i < mesh.sizes.length; i++) tris += mesh.sizes[i] - 2;
  const ev: Evaluated = { key, mesh, buf, bmin, bmax, verts: mesh.pos.length / 3, faces: mesh.sizes.length, tris };
  evalCache.set(o.id, ev);
  return ev;
}

// ------------------------------------------------------------------ helpers
export const sunDirection = (o: SceneObject): Vec3 => applyMat3(eulerToMat3(o.rot), [0, 0, 1]);
export const modelMatrix = (o: SceneObject) => trs(o.loc, o.rot, o.scale);

function cloneObj(o: SceneObject): SceneObject {
  return {
    ...o,
    loc: [...o.loc],
    rot: [...o.rot],
    scale: [...o.scale],
    material: { ...o.material, color: [...o.material.color] },
    modifiers: o.modifiers.map((m) => ({ ...m, params: { ...m.params } })),
    light: o.light ? { ...o.light, color: [...o.light.color] } : undefined,
  };
}

interface Snapshot {
  objects: SceneObject[];
  selection: number[];
  active: number | null;
  world: World;
  render: RenderSettings;
}

const BASE_NAMES: Record<PrimKind, string> = {
  cube: "Cube",
  plane: "Plane",
  grid: "Grid",
  sphere: "Sphere",
  ico: "Icosphere",
  cylinder: "Cylinder",
  cone: "Cone",
  torus: "Torus",
};

export function makePrimitive(kind: PrimKind): PolyMesh {
  const c = core();
  switch (kind) {
    case "cube": return c.cube(2);
    case "plane": return c.plane(2);
    case "grid": return c.grid(10, 2);
    case "sphere": return c.sphere(32, 16, 1);
    case "ico": return c.ico(2, 1);
    case "cylinder": return c.cylinder(32, 1, 2);
    case "cone": return c.cone(32, 1, 0, 2);
    case "torus": return c.torus(48, 16, 1, 0.3);
  }
}

const defaultMaterial = (): Material => ({ color: [0.8, 0.8, 0.8], roughness: 0.5, metallic: 0, emission: 0 });

// ------------------------------------------------------------------ store
export class Store {
  state: SceneState;
  version = 0;
  private listeners = new Set<() => void>();
  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private nextId = 1;
  private nextModId = 1;
  fileName = "untitled";

  constructor() {
    this.state = this.emptyState();
  }

  private emptyState(): SceneState {
    return {
      objects: [],
      selection: [],
      active: null,
      world: { top: [0.32, 0.5, 0.8], horizon: [0.72, 0.8, 0.92], ground: [0.3, 0.3, 0.33], strength: 0.8 },
      render: { samples: 64, width: 640, height: 360, bounces: 5, exposure: 1 },
    };
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;
  emit() {
    this.version++;
    this.listeners.forEach((f) => f());
  }

  // ---- undo / redo
  private snap(): Snapshot {
    const s = this.state;
    return {
      objects: s.objects.map(cloneObj),
      selection: [...s.selection],
      active: s.active,
      world: { ...s.world, top: [...s.world.top], horizon: [...s.world.horizon], ground: [...s.world.ground] },
      render: { ...s.render },
    };
  }
  private restore(sn: Snapshot) {
    this.state = { ...sn, objects: sn.objects.map(cloneObj) };
    this.emit();
  }
  checkpoint() {
    this.undoStack.push(this.snap());
    if (this.undoStack.length > 80) this.undoStack.shift();
    this.redoStack = [];
  }
  dropCheckpoint() {
    this.undoStack.pop();
  }
  undo() {
    const s = this.undoStack.pop();
    if (!s) return;
    this.redoStack.push(this.snap());
    this.restore(s);
  }
  redo() {
    const s = this.redoStack.pop();
    if (!s) return;
    this.undoStack.push(this.snap());
    this.restore(s);
  }
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  // ---- queries
  get(id: number | null) {
    return this.state.objects.find((o) => o.id === id) ?? null;
  }
  get activeObject() {
    return this.get(this.state.active);
  }
  selected(): SceneObject[] {
    return this.state.objects.filter((o) => this.state.selection.includes(o.id));
  }
  isSelected(id: number) {
    return this.state.selection.includes(id);
  }

  private uniqueName(base: string) {
    const names = new Set(this.state.objects.map((o) => o.name));
    if (!names.has(base)) return base;
    for (let i = 1; i < 1000; i++) {
      const n = `${base}.${String(i).padStart(3, "0")}`;
      if (!names.has(n)) return n;
    }
    return base;
  }

  private insert(o: Omit<SceneObject, "id">, select = true) {
    const obj = { ...o, id: this.nextId++ } as SceneObject;
    this.state.objects.push(obj);
    if (select) {
      this.state.selection = [obj.id];
      this.state.active = obj.id;
    }
    return obj;
  }

  // ---- mutations (each is one undo step)
  addPrimitive(kind: PrimKind, loc: Vec3 = [0, 0, 0]) {
    this.checkpoint();
    const lift = kind === "plane" || kind === "grid" ? 0 : 0;
    const o = this.insert({
      name: this.uniqueName(BASE_NAMES[kind]),
      kind: "mesh",
      mesh: makePrimitive(kind),
      loc: [loc[0], loc[1], loc[2] + lift],
      rot: [0, 0, 0],
      scale: [1, 1, 1],
      material: defaultMaterial(),
      modifiers: [],
      smooth: kind === "sphere" || kind === "ico" || kind === "torus",
      smoothAngle: 60,
      visible: true,
    });
    this.emit();
    return o;
  }

  addLight(kind: "point" | "sun") {
    this.checkpoint();
    const o = this.insert({
      name: this.uniqueName(kind === "sun" ? "Sun" : "Point"),
      kind: "light",
      mesh: null,
      loc: kind === "sun" ? [-4, -4, 6] : [3, -3, 4.5],
      rot: kind === "sun" ? [50, 0, -50] : [0, 0, 0],
      scale: [1, 1, 1],
      material: defaultMaterial(),
      modifiers: [],
      smooth: false,
      smoothAngle: 60,
      visible: true,
      light:
        kind === "sun"
          ? { kind, color: [1, 0.95, 0.88], power: 2, radius: 3 }
          : { kind, color: [1, 0.85, 0.7], power: 500, radius: 0.25 },
    });
    this.emit();
    return o;
  }

  select(id: number | null, extend = false) {
    if (id === null) {
      if (!extend) this.state.selection = [];
      this.state.active = extend ? this.state.active : null;
    } else if (extend) {
      if (this.state.selection.includes(id)) {
        this.state.selection = this.state.selection.filter((s) => s !== id);
        if (this.state.active === id) this.state.active = this.state.selection.at(-1) ?? null;
      } else {
        this.state.selection.push(id);
        this.state.active = id;
      }
    } else {
      this.state.selection = [id];
      this.state.active = id;
    }
    this.emit();
  }
  selectAll(on = true) {
    const vis = this.state.objects.filter((o) => o.visible);
    this.state.selection = on ? vis.map((o) => o.id) : [];
    this.state.active = on ? (vis.at(-1)?.id ?? null) : null;
    this.emit();
  }

  deleteSelected() {
    if (!this.state.selection.length) return;
    this.checkpoint();
    const sel = new Set(this.state.selection);
    this.state.objects = this.state.objects.filter((o) => !sel.has(o.id));
    sel.forEach((id) => evalCache.delete(id));
    this.state.selection = [];
    this.state.active = null;
    this.emit();
  }

  duplicateSelected() {
    const sel = this.selected();
    if (!sel.length) return false;
    this.checkpoint();
    const ids: number[] = [];
    for (const o of sel) {
      const c = cloneObj(o);
      c.id = this.nextId++;
      c.name = this.uniqueName(o.name.replace(/\.\d+$/, ""));
      this.state.objects.push(c);
      ids.push(c.id);
    }
    this.state.selection = ids;
    this.state.active = ids.at(-1) ?? null;
    this.emit();
    return true;
  }

  hideSelected() {
    if (!this.state.selection.length) return;
    this.checkpoint();
    this.selected().forEach((o) => (o.visible = false));
    this.state.selection = [];
    this.state.active = null;
    this.emit();
  }
  showAll() {
    this.checkpoint();
    this.state.objects.forEach((o) => (o.visible = true));
    this.emit();
  }

  /** Generic property edit; pass begin=true on the first change of a drag to create an undo step. */
  edit(fn: () => void, begin = true) {
    if (begin) this.checkpoint();
    fn();
    this.emit();
  }

  addModifier(o: SceneObject, type: ModType) {
    this.checkpoint();
    const params: Record<string, number> = {};
    MOD_DEFS[type].params.forEach((p) => (params[p.key] = p.def));
    o.modifiers.push({ id: this.nextModId++, type, enabled: true, params });
    this.emit();
  }
  removeModifier(o: SceneObject, id: number) {
    this.checkpoint();
    o.modifiers = o.modifiers.filter((m) => m.id !== id);
    this.emit();
  }
  moveModifier(o: SceneObject, id: number, dir: -1 | 1) {
    const i = o.modifiers.findIndex((m) => m.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= o.modifiers.length) return;
    this.checkpoint();
    [o.modifiers[i], o.modifiers[j]] = [o.modifiers[j], o.modifiers[i]];
    this.emit();
  }
  applyModifiers(o: SceneObject) {
    if (!o.mesh || !o.modifiers.length) return;
    this.checkpoint();
    o.mesh = evaluateMesh(o.mesh, o.modifiers);
    o.modifiers = [];
    this.emit();
  }

  newScene() {
    this.checkpoint();
    const keep = this.state.render;
    this.state = this.emptyState();
    this.state.render = keep;
    evalCache.clear();
    this.emit();
  }

  // ---- default demo scene
  loadDemo() {
    const c = core();
    this.state = this.emptyState();
    evalCache.clear();
    const mk = (name: string, mesh: PolyMesh, loc: Vec3, mat: Partial<Material>, extra: Partial<SceneObject> = {}) =>
      this.insert(
        {
          name, kind: "mesh", mesh, loc, rot: [0, 0, 0], scale: [1, 1, 1],
          material: { ...defaultMaterial(), ...mat }, modifiers: [], smooth: false, smoothAngle: 60, visible: true,
          ...extra,
        },
        false,
      );
    mk("Floor", c.plane(2), [0, 0, 0], { color: [0.56, 0.57, 0.61], roughness: 0.85 }, { scale: [30, 30, 1] });
    const cube = mk("Cube", c.cube(2), [-2.6, 0.4, 1], { color: [0.92, 0.42, 0.16], roughness: 0.45 });
    cube.modifiers.push({ id: this.nextModId++, type: "subsurf", enabled: true, params: { levels: 2 } });
    cube.smooth = true;
    cube.rot = [0, 0, 20];
    mk("Sphere", c.sphere(48, 24, 1), [0.1, -0.2, 1], { color: [0.95, 0.78, 0.45], roughness: 0.18, metallic: 1 }, { smooth: true });
    mk("Torus", c.torus(56, 20, 1, 0.34), [2.9, 0.9, 0.34], { color: [0.12, 0.62, 0.72], roughness: 0.3 }, { smooth: true });
    const cone = mk("Cone", c.cone(40, 0.7, 0, 1.6), [-0.9, 2.4, 0.8], { color: [0.55, 0.85, 0.35], roughness: 0.6 });
    cone.smooth = true;
    cone.smoothAngle = 50;
    const sun = this.addLightQuiet("sun");
    sun.name = "Sun";
    this.addLightQuiet("point");
    this.state.selection = [this.state.objects[1].id];
    this.state.active = this.state.objects[1].id;
    this.undoStack = [];
    this.redoStack = [];
    this.emit();
  }
  private addLightQuiet(kind: "point" | "sun") {
    const before = this.undoStack.length;
    const o = this.addLight(kind);
    this.undoStack.length = before;
    return o;
  }

  // ---- export / save / load
  exportOBJ(): string {
    const lines = ["# Exported from Ferrous 3D (Rust core)", ""];
    let base = 1;
    for (const o of this.state.objects) {
      if (!o.visible || o.kind !== "mesh") continue;
      const ev = evaluate(o);
      if (!ev) continue;
      const m = modelMatrix(o);
      lines.push(`o ${o.name}`);
      const p = ev.mesh.pos;
      for (let i = 0; i < p.length; i += 3) {
        const x = m[0] * p[i] + m[4] * p[i + 1] + m[8] * p[i + 2] + m[12];
        const y = m[1] * p[i] + m[5] * p[i + 1] + m[9] * p[i + 2] + m[13];
        const z = m[2] * p[i] + m[6] * p[i + 1] + m[10] * p[i + 2] + m[14];
        lines.push(`v ${x.toFixed(5)} ${z.toFixed(5)} ${(-y).toFixed(5)}`); // Z-up -> Y-up
      }
      let k = 0;
      for (let f = 0; f < ev.mesh.sizes.length; f++) {
        const n = ev.mesh.sizes[f];
        const ids: number[] = [];
        for (let j = 0; j < n; j++) ids.push(ev.mesh.idx[k++] + base);
        lines.push(`f ${ids.join(" ")}`);
      }
      base += p.length / 3;
    }
    return lines.join("\n");
  }

  serialize(): string {
    const s = this.state;
    return JSON.stringify({
      format: "ferrous3d",
      version: 1,
      world: s.world,
      render: s.render,
      objects: s.objects.map((o) => ({
        ...o,
        mesh: o.mesh && {
          pos: Array.from(o.mesh.pos, (v) => +v.toFixed(5)),
          sizes: Array.from(o.mesh.sizes),
          idx: Array.from(o.mesh.idx),
        },
      })),
    });
  }

  deserialize(text: string) {
    const d = JSON.parse(text);
    if (d.format !== "ferrous3d") throw new Error("Not a Ferrous 3D project file");
    this.checkpoint();
    evalCache.clear();
    this.state.world = d.world;
    this.state.render = d.render;
    this.state.objects = d.objects.map((o: any) => ({
      ...o,
      id: this.nextId++,
      mesh: o.mesh && {
        pos: new Float32Array(o.mesh.pos),
        sizes: new Uint32Array(o.mesh.sizes),
        idx: new Uint32Array(o.mesh.idx),
      },
    }));
    this.state.selection = [];
    this.state.active = null;
    this.emit();
  }
}

export const toHex = (c: Vec3) =>
  "#" + c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");
export const fromHex = (h: string): Vec3 => [
  parseInt(h.slice(1, 3), 16) / 255,
  parseInt(h.slice(3, 5), 16) / 255,
  parseInt(h.slice(5, 7), 16) / 255,
];
export { DEG };
