// Thin typed bridge to the Rust/WASM core (see /rust-core).
export interface PolyMesh {
  pos: Float32Array; // xyz per vertex
  sizes: Uint32Array; // vertices per face
  idx: Uint32Array; // flattened face vertex indices
}

export interface Buffers {
  tris: Float32Array; // [pos(3) nrm(3)] per triangle corner
  wire: Float32Array; // 2 positions per edge
}

type Exports = Record<string, any> & { memory: WebAssembly.Memory };

export class Core {
  private x: Exports;
  readonly wasmBytes: number;

  constructor(instance: WebAssembly.Instance, wasmBytes: number) {
    this.x = instance.exports as Exports;
    this.wasmBytes = wasmBytes;
  }

  static async fromBytes(bytes: ArrayBuffer | Uint8Array): Promise<Core> {
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const { instance } = await WebAssembly.instantiate(buf as BufferSource, {});
    return new Core(instance, buf.byteLength);
  }

  get memoryBytes() {
    return this.x.memory.buffer.byteLength;
  }

  // ---- memory helpers -------------------------------------------------
  private alloc(bytes: number): number {
    return this.x.alloc(bytes) as number;
  }
  private put<T extends Float32Array | Uint32Array>(a: T): [number, number] {
    const bytes = a.byteLength;
    const ptr = this.alloc(bytes);
    const View = a instanceof Float32Array ? Float32Array : Uint32Array;
    new View(this.x.memory.buffer, ptr, a.length).set(a as never);
    return [ptr, bytes];
  }
  private free(list: [number, number][]) {
    for (const [p, b] of list) this.x.dealloc(p, b);
  }
  private f32(ptr: number, len: number) {
    return new Float32Array(this.x.memory.buffer, ptr, len).slice();
  }
  private u32(ptr: number, len: number) {
    return new Uint32Array(this.x.memory.buffer, ptr, len).slice();
  }

  private takeMesh(): PolyMesh {
    return {
      pos: this.f32(this.x.out_p_ptr(), this.x.out_p_len()),
      sizes: this.u32(this.x.out_s_ptr(), this.x.out_s_len()),
      idx: this.u32(this.x.out_i_ptr(), this.x.out_i_len()),
    };
  }

  private withMesh<R>(m: PolyMesh, fn: (a: number[]) => R): R {
    const mem = [this.put(m.pos), this.put(m.sizes), this.put(m.idx)];
    try {
      return fn([mem[0][0], m.pos.length / 3, mem[1][0], m.sizes.length, mem[2][0], m.idx.length]);
    } finally {
      this.free(mem);
    }
  }

  // ---- primitives -------------------------------------------------------
  cube(size = 2) {
    this.x.prim_cube(size);
    return this.takeMesh();
  }
  plane(size = 2) {
    this.x.prim_plane(size);
    return this.takeMesh();
  }
  grid(n = 10, size = 2) {
    this.x.prim_grid(n, size);
    return this.takeMesh();
  }
  sphere(segs = 32, rings = 16, r = 1) {
    this.x.prim_sphere(segs, rings, r);
    return this.takeMesh();
  }
  ico(sub = 2, r = 1) {
    this.x.prim_ico(sub, r);
    return this.takeMesh();
  }
  cone(n = 32, r1 = 1, r2 = 0, depth = 2) {
    this.x.prim_cone(n, r1, r2, depth);
    return this.takeMesh();
  }
  cylinder(n = 32, r = 1, depth = 2) {
    return this.cone(n, r, r, depth);
  }
  torus(maj = 48, min = 16, R = 1, r = 0.25) {
    this.x.prim_torus(maj, min, R, r);
    return this.takeMesh();
  }

  // ---- modifiers --------------------------------------------------------
  modifier(m: PolyMesh, type: string, p: Record<string, number>): PolyMesh {
    const call = (fn: string, ...extra: number[]) =>
      this.withMesh(m, (a) => {
        const ok = this.x[fn](...a, ...extra);
        return ok ? this.takeMesh() : m;
      });
    switch (type) {
      case "subsurf":
        return call("mod_subsurf", Math.round(p.levels ?? 1));
      case "mirror":
        return call("mod_mirror", Math.round(p.axis ?? 0), p.merge ?? 0.001);
      case "array":
        return call("mod_array", Math.round(p.count ?? 2), p.rx ?? 1.1, p.ry ?? 0, p.rz ?? 0);
      case "displace":
        return call("mod_displace", p.strength ?? 0.3, p.scale ?? 1, p.offset ?? 0);
      case "twist":
        return call("mod_twist", Math.round(p.axis ?? 2), p.angle ?? 90);
      case "smooth":
        return call("mod_smooth", Math.round(p.iterations ?? 3), p.factor ?? 0.5);
      default:
        return m;
    }
  }

  buffers(m: PolyMesh, smooth: boolean, angleDeg: number): Buffers {
    const cos = Math.cos((angleDeg * Math.PI) / 180);
    this.withMesh(m, (a) => this.x.build_buffers(...a, smooth ? 1 : 0, cos));
    return {
      tris: this.f32(this.x.out_f_ptr(), this.x.out_f_len()),
      wire: this.f32(this.x.out_w_ptr(), this.x.out_w_len()),
    };
  }

  /** Nearest hit distance along (o + t*d) against a triangle buffer, or -1. */
  raycast(tris: Float32Array, o: ArrayLike<number>, d: ArrayLike<number>): number {
    const mem = [this.put(tris)];
    try {
      return this.x.ray_mesh(mem[0][0], tris.length, o[0], o[1], o[2], d[0], d[1], d[2]) as number;
    } finally {
      this.free(mem);
    }
  }

  // ---- path tracer ------------------------------------------------------
  rtSetup(
    tris: Float32Array,
    mats: Float32Array,
    lights: Float32Array,
    cam: Float32Array,
    env: Float32Array,
    w: number,
    h: number,
  ) {
    const mem = [this.put(tris), this.put(mats), this.put(lights), this.put(cam), this.put(env)];
    try {
      this.x.rt_setup(
        mem[0][0], tris.length,
        mem[1][0], mats.length,
        mem[2][0], lights.length,
        mem[3][0], mem[4][0],
        w, h,
      );
    } finally {
      this.free(mem);
    }
  }
  rtRows(y0: number, y1: number, sample: number) {
    this.x.rt_rows(y0, y1, sample);
  }
  rtPixels(): Uint8ClampedArray {
    const len = this.x.rt_pixels_len() as number;
    return new Uint8ClampedArray(this.x.memory.buffer, this.x.rt_pixels_ptr(), len).slice();
  }
  rtFree() {
    this.x.rt_free();
  }
}

// ---- singleton ----------------------------------------------------------
let _core: Core | null = null;
let _loading: Promise<Core> | null = null;
export function setCore(c: Core) {
  _core = c;
}
export function core(): Core {
  if (!_core) throw new Error("Rust core not initialised");
  return _core;
}

export function initCore(): Promise<Core> {
  if (_core) return Promise.resolve(_core);
  // memoised so React StrictMode's double effect only instantiates the module once
  return (_loading ??= (async () => {
    const url = (await import("./core.wasm?url")).default as string;
    const res = await fetch(url);
    _core = await Core.fromBytes(await res.arrayBuffer());
    return _core;
  })());
}
