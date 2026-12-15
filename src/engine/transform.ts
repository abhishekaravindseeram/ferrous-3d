import {
  AXES, DEG, applyMat3, axisAngleMat3, eulerToMat3, mat3ToEuler, mulMat3, v3, type Vec3,
} from "./math";
import { pixelSize, project, rayAt, rayLineParam, rayPlane, type View } from "./camera";
import type { Store } from "./scene";

export type Tool = "select" | "move" | "rotate" | "scale";
export type XMode = "move" | "rotate" | "scale";
export interface Handle {
  axis: number; // 0..2, or -1 = centre / free
}

export const AXIS_COLORS = ["#ee4455", "#7fd13b", "#3d8bff"];
const AXIS_LABEL = ["X", "Y", "Z"];
const GIZMO_PX = 92;

function dist2Seg(px: number, py: number, a: number[], b: number[]) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2));
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}

/** perpendicular basis (u, v) with u x v = axis */
function planeBasis(axis: Vec3): [Vec3, Vec3] {
  const ref: Vec3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = v3.norm(v3.cross(ref, axis));
  const v = v3.cross(axis, u);
  return [u, v];
}

function ringPoints(pivot: Vec3, axis: number, radius: number, n = 64) {
  const [u, v] = planeBasis(AXES[axis]);
  const pts: Vec3[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push(v3.add(pivot, v3.add(v3.mul(u, Math.cos(a) * radius), v3.mul(v, Math.sin(a) * radius))));
  }
  return pts;
}

export function gizmoLength(view: View, pivot: Vec3) {
  return GIZMO_PX * pixelSize(view, pivot);
}

export function hitGizmo(view: View, pivot: Vec3, tool: Tool, mx: number, my: number): Handle | null {
  if (tool === "select") return null;
  const c = project(view, pivot);
  if (!c) return null;
  const L = gizmoLength(view, pivot);
  if (tool !== "rotate" && Math.hypot(mx - c[0], my - c[1]) < 9) return { axis: -1 };
  let best: Handle | null = null;
  let bd = 9;
  for (let a = 0; a < 3; a++) {
    if (tool === "rotate") {
      const pts = ringPoints(pivot, a, L * 0.85, 48);
      let prev: number[] | null = null;
      for (const p of pts) {
        const s = project(view, p);
        if (!s) { prev = null; continue; }
        const front = v3.dot(v3.sub(p, pivot), v3.mul(view.fwd, -1)) > -0.05 * L;
        if (prev && front) {
          const d = dist2Seg(mx, my, prev, s);
          if (d < bd) { bd = d; best = { axis: a }; }
        }
        prev = front ? s : null;
      }
    } else {
      const e = project(view, v3.add(pivot, v3.mul(AXES[a], L)));
      if (!e) continue;
      const d = dist2Seg(mx, my, c, e);
      if (d < bd) { bd = d; best = { axis: a }; }
    }
  }
  return best;
}

export function drawGizmo(
  ctx: CanvasRenderingContext2D, view: View, pivot: Vec3, tool: Tool, hover: Handle | null, active: Handle | null,
) {
  if (tool === "select") return;
  const c = project(view, pivot);
  if (!c) return;
  const L = gizmoLength(view, pivot);
  const hi = active ?? hover;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const order = [0, 1, 2].sort((a, b) => {
    const da = v3.dot(AXES[a], view.fwd), db = v3.dot(AXES[b], view.fwd);
    return da - db;
  });
  for (const a of order) {
    const hot = hi?.axis === a;
    const col = hot ? "#ffe45e" : AXIS_COLORS[a];
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = hot ? 4 : 2.5;
    if (tool === "rotate") {
      const pts = ringPoints(pivot, a, L * 0.85, 64);
      for (let pass = 0; pass < 2; pass++) {
        ctx.globalAlpha = pass === 0 ? 0.28 : 1;
        ctx.beginPath();
        let pen = false;
        for (const p of pts) {
          const s = project(view, p);
          const front = v3.dot(v3.sub(p, pivot), v3.mul(view.fwd, -1)) > -0.05 * L;
          if (!s || (pass === 1) !== front) { pen = false; continue; }
          if (!pen) { ctx.moveTo(s[0], s[1]); pen = true; } else ctx.lineTo(s[0], s[1]);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    } else {
      const end = v3.add(pivot, v3.mul(AXES[a], L));
      const e = project(view, end);
      if (!e) continue;
      ctx.beginPath();
      ctx.moveTo(c[0], c[1]);
      ctx.lineTo(e[0], e[1]);
      ctx.stroke();
      const ang = Math.atan2(e[1] - c[1], e[0] - c[0]);
      if (tool === "move") {
        ctx.beginPath();
        ctx.moveTo(e[0] + Math.cos(ang) * 14, e[1] + Math.sin(ang) * 14);
        ctx.lineTo(e[0] + Math.cos(ang + 2.5) * 8, e[1] + Math.sin(ang + 2.5) * 8);
        ctx.lineTo(e[0] + Math.cos(ang - 2.5) * 8, e[1] + Math.sin(ang - 2.5) * 8);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillRect(e[0] - 5, e[1] - 5, 10, 10);
      }
    }
  }
  if (tool !== "rotate") {
    ctx.beginPath();
    ctx.arc(c[0], c[1], 6, 0, Math.PI * 2);
    ctx.fillStyle = hi?.axis === -1 ? "#ffe45e" : "rgba(255,255,255,0.92)";
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.5)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.restore();
}

// ------------------------------------------------------------------ sessions
interface Init {
  id: number;
  loc: Vec3;
  rot: Vec3;
  scale: Vec3;
}

export interface Session {
  mode: XMode;
  axis: number;
  plane: boolean;
  numeric: string;
  source: "modal" | "gizmo";
  pivot: Vec3;
  init: Init[];
  mx0: number;
  my0: number;
  t0: number;
  a0: number;
  d0: number;
  startHit: Vec3 | null;
  info: string;
}

function medianPivot(items: Init[]): Vec3 {
  const s: Vec3 = [0, 0, 0];
  items.forEach((i) => { s[0] += i.loc[0]; s[1] += i.loc[1]; s[2] += i.loc[2]; });
  return v3.mul(s, 1 / Math.max(1, items.length));
}

export function selectionPivot(store: Store): Vec3 | null {
  const sel = store.selected().filter((o) => o.visible);
  if (!sel.length) return null;
  return medianPivot(sel.map((o) => ({ id: o.id, loc: o.loc, rot: o.rot, scale: o.scale })));
}

function axisVector(s: Session, view: View): Vec3 {
  return s.axis >= 0 ? AXES[s.axis] : v3.mul(view.fwd, -1);
}

function angleIn(axis: Vec3, d: Vec3) {
  const [u, v] = planeBasis(axis);
  return Math.atan2(v3.dot(d, v), v3.dot(d, u));
}
const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export function beginSession(
  store: Store, view: View, mode: XMode, mx: number, my: number, axis = -1, source: "modal" | "gizmo" = "modal",
): Session | null {
  const sel = store.selected().filter((o) => o.visible);
  if (!sel.length) return null;
  store.checkpoint();
  const init = sel.map((o) => ({ id: o.id, loc: [...o.loc] as Vec3, rot: [...o.rot] as Vec3, scale: [...o.scale] as Vec3 }));
  const s: Session = {
    mode, axis, plane: false, numeric: "", source, pivot: medianPivot(init), init,
    mx0: mx, my0: my, t0: 0, a0: 0, d0: 1, startHit: null, info: "",
  };
  restartBaselines(s, view, mx, my);
  return s;
}

/** Recompute the mouse baselines (used when the constraint axis changes mid-session). */
export function restartBaselines(s: Session, view: View, mx: number, my: number) {
  const ray = rayAt(view, mx, my);
  const ax = axisVector(s, view);
  s.mx0 = mx;
  s.my0 = my;
  s.startHit = rayPlane(ray, s.pivot, v3.mul(view.fwd, -1));
  const t = s.axis >= 0 ? rayLineParam(ray, s.pivot, AXES[s.axis]) : null;
  s.t0 = t ?? 0;
  if (s.mode === "move" && s.axis >= 0 && s.plane) s.startHit = rayPlane(ray, s.pivot, AXES[s.axis]);
  const p = project(view, s.pivot);
  if (s.source === "gizmo" && s.mode === "rotate" && s.axis >= 0) {
    const hit = rayPlane(ray, s.pivot, ax);
    s.a0 = hit ? angleIn(ax, v3.sub(hit, s.pivot)) : 0;
  } else if (p) {
    s.a0 = Math.atan2(my - p[1], mx - p[0]);
    s.d0 = Math.max(8, Math.hypot(mx - p[0], my - p[1]));
  }
  if (s.mode === "scale" && s.source === "gizmo" && s.axis >= 0 && Math.abs(s.t0) < 1e-3) s.t0 = 1e-3;
}

export function updateSession(s: Session, store: Store, view: View, mx: number, my: number) {
  const ray = rayAt(view, mx, my);
  const num = s.numeric !== "" && s.numeric !== "-" && s.numeric !== "." ? parseFloat(s.numeric) : NaN;
  const hasNum = Number.isFinite(num);
  const axName = s.axis >= 0 ? AXIS_LABEL[s.axis] : "";
  const apply = (fn: (i: Init) => { loc: Vec3; rot?: Vec3; scale?: Vec3 }) => {
    for (const i of s.init) {
      const o = store.get(i.id);
      if (!o) continue;
      const r = fn(i);
      o.loc = r.loc;
      if (r.rot) o.rot = r.rot;
      if (r.scale) o.scale = r.scale;
    }
  };

  if (s.mode === "move") {
    let delta: Vec3 = [0, 0, 0];
    if (hasNum) {
      delta[s.axis >= 0 ? s.axis : 0] = num;
    } else if (s.axis >= 0 && !s.plane) {
      const t = rayLineParam(ray, s.pivot, AXES[s.axis]);
      if (t !== null) delta = v3.mul(AXES[s.axis], t - s.t0);
    } else if (s.startHit) {
      const hit = rayPlane(ray, s.pivot, s.axis >= 0 ? AXES[s.axis] : v3.mul(view.fwd, -1));
      if (hit) delta = v3.sub(hit, s.startHit);
    }
    apply((i) => ({ loc: v3.add(i.loc, delta) }));
    s.info = `Move ${s.plane ? "excluding " : ""}${axName || "free"}   Δ ${delta.map((d) => d.toFixed(3)).join("  ")}`;
  } else if (s.mode === "rotate") {
    const ax = axisVector(s, view);
    let ang = 0;
    if (hasNum) ang = num * DEG;
    else if (s.source === "gizmo" && s.axis >= 0) {
      const hit = rayPlane(ray, s.pivot, ax);
      if (hit) ang = wrapPi(angleIn(ax, v3.sub(hit, s.pivot)) - s.a0);
    } else {
      const p = project(view, s.pivot);
      if (p) {
        const d = wrapPi(Math.atan2(my - p[1], mx - p[0]) - s.a0);
        ang = v3.dot(ax, view.fwd) < 0 ? -d : d;
      }
    }
    const R = axisAngleMat3(ax, ang);
    apply((i) => ({
      loc: v3.add(s.pivot, applyMat3(R, v3.sub(i.loc, s.pivot))),
      rot: mat3ToEuler(mulMat3(R, eulerToMat3(i.rot))),
    }));
    s.info = `Rotate ${axName || "view"}   ${(ang / DEG).toFixed(2)}°`;
  } else {
    let f = 1;
    if (hasNum) f = num;
    else if (s.source === "gizmo" && s.axis >= 0) {
      const t = rayLineParam(ray, s.pivot, AXES[s.axis]);
      f = t === null ? 1 : t / s.t0;
    } else {
      const p = project(view, s.pivot);
      if (p) f = Math.hypot(mx - p[0], my - p[1]) / s.d0;
    }
    const sv: Vec3 = [1, 1, 1];
    if (s.axis >= 0 && !s.plane) sv[s.axis] = f;
    else if (s.axis >= 0 && s.plane) sv.forEach((_, k) => { if (k !== s.axis) sv[k] = f; });
    else sv[0] = sv[1] = sv[2] = f;
    apply((i) => ({
      loc: [
        s.pivot[0] + (i.loc[0] - s.pivot[0]) * sv[0],
        s.pivot[1] + (i.loc[1] - s.pivot[1]) * sv[1],
        s.pivot[2] + (i.loc[2] - s.pivot[2]) * sv[2],
      ],
      scale: [i.scale[0] * sv[0], i.scale[1] * sv[1], i.scale[2] * sv[2]],
    }));
    s.info = `Scale ${axName || "uniform"}   ×${f.toFixed(3)}`;
  }
  if (s.numeric) s.info += `   [${s.numeric}]`;
  store.emit();
}

export function cancelSession(s: Session, store: Store) {
  for (const i of s.init) {
    const o = store.get(i.id);
    if (o) { o.loc = [...i.loc]; o.rot = [...i.rot]; o.scale = [...i.scale]; }
  }
  store.dropCheckpoint(); // discard the undo step created at begin
  store.emit();
}
