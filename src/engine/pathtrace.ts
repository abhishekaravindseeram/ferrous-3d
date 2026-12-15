import { core } from "./core";
import { evaluate, modelMatrix, sunDirection, type SceneState } from "./scene";
import type { Camera } from "./camera";
import { makeView } from "./camera";
import { DEG, normalMatrix, transformDir, transformPoint, v3, type Vec3 } from "./math";

const lin = (c: Vec3): Vec3 => [Math.pow(c[0], 2.2), Math.pow(c[1], 2.2), Math.pow(c[2], 2.2)];

export interface RtScene {
  tris: Float32Array;
  mats: Float32Array;
  lights: Float32Array;
  cam: Float32Array;
  env: Float32Array;
  triCount: number;
}

/** Flatten the scene into the plain arrays the Rust path tracer expects. */
export function buildRtScene(state: SceneState, camera: Camera, aspect: number): RtScene {
  const tris: number[] = [];
  const mats: number[] = [];
  const lights: number[] = [];

  for (const o of state.objects) {
    if (!o.visible) continue;
    if (o.kind === "mesh") {
      const ev = evaluate(o);
      if (!ev) continue;
      const matIdx = mats.length / 8;
      const c = lin(o.material.color);
      mats.push(c[0], c[1], c[2], o.material.roughness, o.material.metallic, o.material.emission, 0, 0);
      const M = modelMatrix(o);
      const N = normalMatrix(M);
      const src = ev.buf.tris;
      const nrm = (x: number, y: number, z: number): Vec3 =>
        v3.norm([N[0] * x + N[3] * y + N[6] * z, N[1] * x + N[4] * y + N[7] * z, N[2] * x + N[5] * y + N[8] * z]);
      // mirrored (negative-scale) objects flip winding, normals stay valid for two-sided shading
      for (let t = 0; t < src.length; t += 18) {
        const p: Vec3[] = [];
        const n: Vec3[] = [];
        for (let k = 0; k < 3; k++) {
          const b = t + k * 6;
          p.push(transformPoint(M, [src[b], src[b + 1], src[b + 2]]));
          n.push(nrm(src[b + 3], src[b + 4], src[b + 5]));
        }
        tris.push(...p[0], ...p[1], ...p[2], ...n[0], ...n[1], ...n[2], matIdx);
      }
    } else if (o.light) {
      const l = o.light;
      const col = lin(l.color);
      if (l.kind === "sun") {
        const d = sunDirection(o);
        lights.push(1, d[0], d[1], d[2], col[0] * l.power, col[1] * l.power, col[2] * l.power, l.radius * DEG);
      } else {
        const k = l.power / (4 * Math.PI * Math.PI);
        lights.push(0, o.loc[0], o.loc[1], o.loc[2], col[0] * k, col[1] * k, col[2] * k, l.radius);
      }
    }
  }
  if (!mats.length) mats.push(0.8, 0.8, 0.8, 0.5, 0, 0, 0, 0);

  const view = makeView(camera, 1000 * aspect, 1000);
  const cam = new Float32Array([...view.eye, ...camera.target, ...view.up, camera.fov]);
  const w = state.world;
  const t = lin(w.top), h = lin(w.horizon), g = lin(w.ground);
  const env = new Float32Array([...t, ...h, ...g, w.strength, state.render.exposure, state.render.bounces]);
  void transformDir;
  return {
    tris: new Float32Array(tris),
    mats: new Float32Array(mats),
    lights: new Float32Array(lights),
    cam,
    env,
    triCount: tris.length / 19,
  };
}

/** Progressive render job: call step() from requestAnimationFrame. */
export class RenderJob {
  sample = 0;
  row = 0;
  done = false;
  private rows = 4;
  readonly w: number;
  readonly h: number;
  readonly samples: number;
  readonly triCount: number;
  elapsed = 0;

  constructor(scene: RtScene, w: number, h: number, samples: number) {
    this.w = w;
    this.h = h;
    this.samples = samples;
    this.triCount = scene.triCount;
    core().rtSetup(scene.tris, scene.mats, scene.lights, scene.cam, scene.env, w, h);
  }

  /** Render for roughly `budgetMs`; returns true when anything changed. */
  step(budgetMs = 18): boolean {
    if (this.done) return false;
    const c = core();
    const t0 = performance.now();
    while (!this.done && performance.now() - t0 < budgetMs) {
      const y1 = Math.min(this.row + this.rows, this.h);
      const a = performance.now();
      c.rtRows(this.row, y1, this.sample);
      const per = (performance.now() - a) / Math.max(1, y1 - this.row);
      this.rows = Math.max(1, Math.min(this.h, Math.floor((budgetMs * 0.5) / Math.max(0.01, per))));
      this.row = y1;
      if (this.row >= this.h) {
        this.row = 0;
        this.sample++;
        if (this.sample >= this.samples) this.done = true;
      }
    }
    this.elapsed += performance.now() - t0;
    return true;
  }

  get progress() {
    return Math.min(1, (this.sample + this.row / this.h) / this.samples);
  }

  pixels() {
    return core().rtPixels();
  }

  dispose() {
    core().rtFree();
  }
}
