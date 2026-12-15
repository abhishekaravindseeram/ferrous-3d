import {
  invert, multiply, orthographic, perspective, transformPoint, v3, viewFromBasis, type M4, type Vec3,
} from "./math";

export interface Camera {
  target: Vec3;
  yaw: number; // radians around Z
  pitch: number; // radians elevation
  dist: number;
  ortho: boolean;
  fov: number; // vertical degrees
}

export const defaultCamera = (): Camera => ({
  target: [0, 0.3, 0.9],
  yaw: -0.82,
  pitch: 0.44,
  dist: 13,
  ortho: false,
  fov: 40,
});

export interface View {
  eye: Vec3;
  right: Vec3;
  up: Vec3;
  fwd: Vec3;
  view: M4;
  proj: M4;
  vp: M4;
  inv: M4;
  w: number;
  h: number;
  ortho: boolean;
  fov: number;
  halfH: number;
}

export function makeView(c: Camera, w: number, h: number): View {
  const cp = Math.cos(c.pitch);
  const e: Vec3 = [cp * Math.cos(c.yaw), cp * Math.sin(c.yaw), Math.sin(c.pitch)];
  const eye = v3.add(c.target, v3.mul(e, c.dist));
  const fwd = v3.mul(e, -1);
  const right: Vec3 = [-Math.sin(c.yaw), Math.cos(c.yaw), 0];
  const up = v3.cross(right, fwd);
  const aspect = w / Math.max(1, h);
  const halfH = c.dist * Math.tan((c.fov * Math.PI) / 360);
  const proj = c.ortho ? orthographic(halfH * aspect, halfH, -4000, 4000) : perspective(c.fov, aspect, 0.05, 2500);
  const view = viewFromBasis(eye, right, up, fwd);
  const vp = multiply(proj, view);
  return { eye, right, up, fwd, view, proj, vp, inv: invert(vp), w, h, ortho: c.ortho, fov: c.fov, halfH };
}

/** World -> screen pixels. Returns null when behind the camera. */
export function project(v: View, p: ArrayLike<number>): [number, number, number] | null {
  const x = p[0], y = p[1], z = p[2];
  const cw = v.vp[3] * x + v.vp[7] * y + v.vp[11] * z + v.vp[15];
  if (cw <= 1e-6) return null;
  const q = transformPoint(v.vp, p);
  return [(q[0] * 0.5 + 0.5) * v.w, (1 - (q[1] * 0.5 + 0.5)) * v.h, q[2]];
}

export function rayAt(v: View, sx: number, sy: number): { o: Vec3; d: Vec3 } {
  const nx = (sx / v.w) * 2 - 1;
  const ny = 1 - (sy / v.h) * 2;
  const a = transformPoint(v.inv, [nx, ny, -1]);
  const b = transformPoint(v.inv, [nx, ny, 1]);
  return { o: a, d: v3.norm(v3.sub(b, a)) };
}

/** World units covered by one screen pixel at point p. */
export function pixelSize(v: View, p: ArrayLike<number>): number {
  if (v.ortho) return (2 * v.halfH) / v.h;
  const depth = Math.max(0.01, v3.dot(v3.sub(p, v.eye), v.fwd));
  return (2 * depth * Math.tan((v.fov * Math.PI) / 360)) / v.h;
}

export function rayPlane(r: { o: Vec3; d: Vec3 }, p: Vec3, n: Vec3): Vec3 | null {
  const den = v3.dot(r.d, n);
  if (Math.abs(den) < 1e-6) return null;
  const t = v3.dot(v3.sub(p, r.o), n) / den;
  return v3.add(r.o, v3.mul(r.d, t));
}

/** Parameter along line (p + t*a) closest to the ray. */
export function rayLineParam(r: { o: Vec3; d: Vec3 }, p: Vec3, a: Vec3): number | null {
  const w = v3.sub(r.o, p);
  const b = v3.dot(r.d, a);
  const d = v3.dot(r.d, w);
  const e = v3.dot(a, w);
  const den = 1 - b * b;
  if (den < 1e-4) return null;
  return (e - b * d) / den;
}

export function frameBox(c: Camera, lo: Vec3, hi: Vec3) {
  c.target = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const r = Math.max(0.5, v3.len(v3.sub(hi, lo)) / 2);
  c.dist = (r / Math.sin((c.fov * Math.PI) / 360)) * 0.95;
}
