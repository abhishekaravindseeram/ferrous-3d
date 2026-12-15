import { useEffect, useRef } from "react";
import { Renderer, type Shading } from "@/engine/gl";
import { core } from "@/engine/core";
import { frameBox, makeView, pixelSize, project, rayAt, type Camera, type View } from "@/engine/camera";
import { evaluate, modelMatrix, sunDirection, type Store } from "@/engine/scene";
import { AXES, invert, transformDir, transformPoint, v3, type Vec3 } from "@/engine/math";
import {
  AXIS_COLORS, beginSession, cancelSession, drawGizmo, hitGizmo, restartBaselines, selectionPivot, updateSession,
  type Handle, type Session, type Tool, type XMode,
} from "@/engine/transform";
import { Btn } from "./widgets";

export interface Overlays {
  grid: boolean;
  wire: boolean;
}
export type ViewCmd = "front" | "back" | "right" | "left" | "top" | "bottom" | "persp" | "frameSel" | "frameAll" | "reset";

const HALF_PI = Math.PI / 2;

export function viewCommand(store: Store, cam: Camera, cmd: ViewCmd) {
  const snap = (yaw: number, pitch: number) => {
    cam.yaw = yaw;
    cam.pitch = pitch;
    cam.ortho = true;
  };
  switch (cmd) {
    case "front": snap(-HALF_PI, 0); break;
    case "back": snap(HALF_PI, 0); break;
    case "right": snap(0, 0); break;
    case "left": snap(Math.PI, 0); break;
    case "top": snap(-HALF_PI, HALF_PI); break;
    case "bottom": snap(-HALF_PI, -HALF_PI); break;
    case "persp": cam.ortho = !cam.ortho; break;
    case "reset": Object.assign(cam, { target: [0, 0.3, 0.9], yaw: -0.82, pitch: 0.44, dist: 13, ortho: false }); break;
    case "frameSel":
    case "frameAll": {
      let objs = cmd === "frameSel" ? store.selected() : store.state.objects;
      objs = objs.filter((o) => o.visible);
      if (!objs.length) objs = store.state.objects.filter((o) => o.visible);
      const lo: Vec3 = [Infinity, Infinity, Infinity];
      const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (const o of objs) {
        if (o.kind === "light") {
          for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], o.loc[k]); hi[k] = Math.max(hi[k], o.loc[k]); }
          continue;
        }
        const ev = evaluate(o);
        if (!ev) continue;
        const M = modelMatrix(o);
        for (let c = 0; c < 8; c++) {
          const p = transformPoint(M, [c & 1 ? ev.bmax[0] : ev.bmin[0], c & 2 ? ev.bmax[1] : ev.bmin[1], c & 4 ? ev.bmax[2] : ev.bmin[2]]);
          for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
        }
      }
      if (isFinite(lo[0])) frameBox(cam, lo, hi);
      break;
    }
  }
  store.emit();
}

function viewName(c: Camera) {
  const e = 1e-3;
  const y = ((c.yaw % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const near = (a: number, b: number) => Math.abs(a - b) < e;
  let n = "User";
  if (near(Math.abs(c.pitch), HALF_PI)) n = c.pitch > 0 ? "Top" : "Bottom";
  else if (near(c.pitch, 0)) {
    if (near(y, 1.5 * Math.PI)) n = "Front";
    else if (near(y, HALF_PI)) n = "Back";
    else if (near(y, 0) || near(y, 2 * Math.PI)) n = "Right";
    else if (near(y, Math.PI)) n = "Left";
  }
  return `${n} ${c.ortho ? "Orthographic" : "Perspective"}`;
}

interface Props {
  store: Store;
  camera: Camera;
  tool: Tool;
  shading: Shading;
  setShading: (s: Shading) => void;
  overlays: Overlays;
  setOverlays: (o: Overlays) => void;
  onAddMenu: (clientX: number, clientY: number) => void;
}

const NAV_R = 38;

export default function Viewport(props: Props) {
  const { store, camera } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const glCanvas = useRef<HTMLCanvasElement>(null);
  const ovCanvas = useRef<HTMLCanvasElement>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const dirty = useRef(true);
  const rendererRef = useRef<Renderer | null>(null);
  const viewRef = useRef<View | null>(null);
  const session = useRef<Session | null>(null);
  const hover = useRef<Handle | null>(null);
  const activeHandle = useRef<Handle | null>(null);
  const mouse = useRef({ x: 0, y: 0, inside: false });
  const nav = useRef<{ mode: "orbit" | "pan" | "zoom"; x: number; y: number } | null>(null);
  const pending = useRef<{ x: number; y: number; shift: boolean; moved: boolean } | null>(null);
  const navHover = useRef(-1);

  // redraw on any prop change
  useEffect(() => {
    dirty.current = true;
  });

  useEffect(() => {
    const canvas = glCanvas.current!;
    const ov = ovCanvas.current!;
    let renderer: Renderer;
    try {
      renderer = new Renderer(canvas);
    } catch (e) {
      console.error(e);
      return;
    }
    rendererRef.current = renderer;
    const unsub = store.subscribe(() => (dirty.current = true));

    const resize = () => {
      const r = wrap.current!.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.floor(r.width)), h = Math.max(1, Math.floor(r.height));
      canvas.width = w * dpr; canvas.height = h * dpr;
      ov.width = w * dpr; ov.height = h * dpr;
      renderer.resize(canvas.width, canvas.height);
      dirty.current = true;
    };
    const ro = new ResizeObserver(resize);
    ro.observe(wrap.current!);
    resize();

    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      if (!dirty.current) return;
      dirty.current = false;
      draw();
    };

    const navCenter = (w: number): [number, number] => [w - 56, 62];

    const draw = () => {
      const p = propsRef.current;
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.width / dpr, h = canvas.height / dpr;
      const view = makeView(camera, w, h);
      viewRef.current = view;
      renderer.render(store.state, view, {
        shading: p.shading, grid: p.overlays.grid, overlayWire: p.overlays.wire,
        target: camera.target, dist: camera.dist, ortho: camera.ortho,
      });
      const ctx = ov.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      drawOverlay(ctx, view, w, h);
    };

    const drawOverlay = (ctx: CanvasRenderingContext2D, view: View, w: number, h: number) => {
      const p = propsRef.current;
      const st = store.state;
      ctx.font = "11px Inter, system-ui, sans-serif";
      ctx.textBaseline = "alphabetic";

      // lights + origins
      for (const o of st.objects) {
        if (!o.visible) continue;
        const sel = st.selection.includes(o.id);
        const act = st.active === o.id;
        const s = project(view, o.loc);
        if (!s) continue;
        const col = act && sel ? "#ffdc50" : sel ? "#fa8c0d" : "#c8c8c8";
        if (o.kind === "light" && o.light) {
          const g = project(view, [o.loc[0], o.loc[1], 0]);
          if (g) {
            ctx.strokeStyle = "rgba(200,200,200,0.35)";
            ctx.setLineDash([3, 4]);
            ctx.beginPath(); ctx.moveTo(s[0], s[1]); ctx.lineTo(g[0], g[1]); ctx.stroke();
            ctx.setLineDash([]);
          }
          ctx.strokeStyle = col; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.arc(s[0], s[1], 6, 0, 7); ctx.stroke();
          for (let i = 0; i < 8; i++) {
            const a = (i / 8) * Math.PI * 2;
            ctx.beginPath();
            ctx.moveTo(s[0] + Math.cos(a) * 9, s[1] + Math.sin(a) * 9);
            ctx.lineTo(s[0] + Math.cos(a) * 13, s[1] + Math.sin(a) * 13);
            ctx.stroke();
          }
          if (o.light.kind === "sun") {
            const d = sunDirection(o);
            const e = project(view, v3.add(o.loc, v3.mul(d, -3)));
            if (e) {
              ctx.beginPath(); ctx.moveTo(s[0], s[1]); ctx.lineTo(e[0], e[1]); ctx.stroke();
              ctx.fillStyle = col;
              ctx.beginPath(); ctx.arc(e[0], e[1], 3, 0, 7); ctx.fill();
            }
          }
        } else if (sel) {
          ctx.fillStyle = col;
          ctx.beginPath(); ctx.arc(s[0], s[1], 3.2, 0, 7); ctx.fill();
        }
      }

      // transform gizmo
      const pivot = selectionPivot(store);
      const sess = session.current;
      if (pivot && p.tool !== "select" && !(sess && sess.source === "modal")) {
        drawGizmo(ctx, view, pivot, p.tool, hover.current, activeHandle.current);
      }

      // navigation gizmo
      const [cx, cy] = navCenter(w);
      const items: { a: Vec3; neg: boolean; i: number; z: number; x: number; y: number }[] = [];
      for (let i = 0; i < 3; i++) for (const neg of [false, true]) {
        const a = v3.mul(AXES[i], neg ? -1 : 1);
        items.push({ a, neg, i, z: v3.dot(a, view.fwd), x: cx + v3.dot(a, view.right) * NAV_R, y: cy - v3.dot(a, view.up) * NAV_R });
      }
      items.sort((q, r) => r.z - q.z);
      if (navHover.current >= 0) {
        ctx.fillStyle = "rgba(255,255,255,0.08)";
        ctx.beginPath(); ctx.arc(cx, cy, NAV_R + 14, 0, 7); ctx.fill();
      }
      for (const it of items) {
        const col = AXIS_COLORS[it.i];
        if (!it.neg) {
          ctx.strokeStyle = col; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(it.x, it.y); ctx.stroke();
        }
        const hot = navHover.current === it.i * 2 + (it.neg ? 1 : 0);
        ctx.beginPath(); ctx.arc(it.x, it.y, it.neg ? 6.5 : 8.5, 0, 7);
        ctx.fillStyle = it.neg ? (hot ? "#ddd" : "rgba(60,60,64,0.9)") : col;
        ctx.fill();
        if (it.neg) { ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.stroke(); }
        if (!it.neg) {
          ctx.fillStyle = "#101010"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.font = "bold 10px Inter, sans-serif";
          ctx.fillText("XYZ"[it.i], it.x, it.y + 0.5);
        }
      }
      ctx.textAlign = "left"; ctx.textBaseline = "alphabetic"; ctx.font = "11px Inter, system-ui, sans-serif";

      // labels
      ctx.fillStyle = "rgba(235,235,235,0.9)";
      ctx.font = "13px Inter, system-ui, sans-serif";
      ctx.fillText(viewName(camera), 14, 24);
      ctx.fillStyle = "rgba(235,235,235,0.6)";
      ctx.font = "11px Inter, system-ui, sans-serif";
      const act = store.activeObject;
      ctx.fillText(`(1) Scene Collection | ${act ? act.name : "—"}`, 14, 42);

      if (sess) {
        const text = sess.info;
        const tw = ctx.measureText(text).width + 28;
        ctx.fillStyle = "rgba(20,20,20,0.88)";
        ctx.beginPath(); ctx.roundRect(w / 2 - tw / 2, h - 52, tw, 28, 6); ctx.fill();
        ctx.fillStyle = "#ffd25a"; ctx.textAlign = "center";
        ctx.fillText(text, w / 2, h - 33);
        ctx.fillStyle = "rgba(255,255,255,0.45)";
        ctx.fillText("X/Y/Z axis · Shift+X plane · type a number · Enter ✓ · Esc ✗", w / 2, h - 12);
        ctx.textAlign = "left";
      }
    };

    // ---------- picking
    const pick = (mx: number, my: number, extend: boolean) => {
      const view = viewRef.current!;
      const ray = rayAt(view, mx, my);
      let bestId: number | null = null;
      let bestT = Infinity;
      for (const o of store.state.objects) {
        if (!o.visible) continue;
        if (o.kind === "light") {
          const s = project(view, o.loc);
          if (s && Math.hypot(s[0] - mx, s[1] - my) < 14) {
            const t = Math.max(0.01, v3.dot(v3.sub(o.loc, ray.o), ray.d)) * 0.98;
            if (t < bestT) { bestT = t; bestId = o.id; }
          }
          continue;
        }
        const ev = evaluate(o);
        if (!ev) continue;
        const inv = invert(modelMatrix(o));
        const lo = transformPoint(inv, ray.o);
        const ld = transformDir(inv, ray.d);
        // local AABB slab test
        let t0 = 0, t1 = Infinity, ok = true;
        for (let k = 0; k < 3 && ok; k++) {
          if (Math.abs(ld[k]) < 1e-12) { if (lo[k] < ev.bmin[k] - 1e-4 || lo[k] > ev.bmax[k] + 1e-4) ok = false; }
          else {
            let a = (ev.bmin[k] - 1e-4 - lo[k]) / ld[k], b = (ev.bmax[k] + 1e-4 - lo[k]) / ld[k];
            if (a > b) [a, b] = [b, a];
            t0 = Math.max(t0, a); t1 = Math.min(t1, b);
            if (t0 > t1) ok = false;
          }
        }
        if (!ok || t0 > bestT) continue;
        const t = core().raycast(ev.buf.tris, lo, ld);
        if (t > 0 && t < bestT) { bestT = t; bestId = o.id; }
      }
      store.select(bestId, extend);
    };

    // ---------- pointer
    const local = (e: { clientX: number; clientY: number }) => {
      const r = wrap.current!.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const navHit = (x: number, y: number) => {
      const view = viewRef.current;
      if (!view) return -1;
      const [cx, cy] = navCenter(view.w);
      let best = -1, bz = Infinity;
      for (let i = 0; i < 3; i++) for (const neg of [false, true]) {
        const a = v3.mul(AXES[i], neg ? -1 : 1);
        const px = cx + v3.dot(a, view.right) * NAV_R, py = cy - v3.dot(a, view.up) * NAV_R;
        const z = v3.dot(a, view.fwd);
        if (Math.hypot(px - x, py - y) < 10 && z < bz) { bz = z; best = i * 2 + (neg ? 1 : 0); }
      }
      return best;
    };

    const finishSession = () => {
      session.current = null;
      activeHandle.current = null;
      store.emit();
    };

    const onDown = (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest("button")) return; // on-screen pan/zoom buttons handle themselves
      const { x, y } = local(e);
      mouse.current = { x, y, inside: true };
      wrap.current!.focus();
      const view = viewRef.current;
      if (!view) return;
      if (session.current) {
        if (e.button === 0) finishSession();
        else if (e.button === 2) { cancelSession(session.current, store); finishSession(); }
        return;
      }
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)) {
        nav.current = { mode: e.shiftKey ? "pan" : e.ctrlKey ? "zoom" : "orbit", x, y };
        return;
      }
      if (e.button !== 0) return;
      const nh = navHit(x, y);
      if (nh >= 0) {
        const a = v3.mul(AXES[nh >> 1], nh & 1 ? -1 : 1);
        if (Math.abs(a[2]) > 0.5) camera.pitch = a[2] > 0 ? HALF_PI : -HALF_PI;
        else { camera.yaw = Math.atan2(a[1], a[0]); camera.pitch = 0; }
        camera.ortho = true;
        store.emit();
        return;
      }
      const pivot = selectionPivot(store);
      const tool = propsRef.current.tool;
      if (pivot && tool !== "select") {
        const hnd = hitGizmo(view, pivot, tool, x, y);
        if (hnd) {
          const s = beginSession(store, view, tool as XMode, x, y, hnd.axis, "gizmo");
          if (s) {
            session.current = s;
            activeHandle.current = hnd;
            dirty.current = true;
            return;
          }
        }
      }
      pending.current = { x, y, shift: e.shiftKey, moved: false };
    };

    const onMove = (e: PointerEvent) => {
      const { x, y } = local(e);
      const dx = x - mouse.current.x, dy = y - mouse.current.y;
      mouse.current = { x, y, inside: true };
      const view = viewRef.current;
      if (!view) return;
      const s = session.current;
      if (s) {
        updateSession(s, store, view, x, y);
        return;
      }
      const doNav = (mode: "orbit" | "pan" | "zoom") => {
        if (mode === "orbit") {
          camera.yaw -= dx * 0.0085;
          camera.pitch = Math.max(-HALF_PI, Math.min(HALF_PI, camera.pitch + dy * 0.0085));
          if (camera.ortho && (Math.abs(dx) > 0 || Math.abs(dy) > 0)) { /* keep ortho while orbiting */ }
        } else if (mode === "pan") {
          const ps = pixelSize(view, camera.target);
          camera.target = v3.add(camera.target, v3.add(v3.mul(view.right, -dx * ps), v3.mul(view.up, dy * ps)));
        } else camera.dist = Math.max(0.2, Math.min(900, camera.dist * Math.exp(dy * 0.01)));
        store.emit();
      };
      if (nav.current) { doNav(nav.current.mode); return; }
      const pd = pending.current;
      if (pd) {
        if (!pd.moved && Math.hypot(x - pd.x, y - pd.y) > 4) pd.moved = true;
        if (pd.moved) doNav(e.shiftKey ? "pan" : e.ctrlKey ? "zoom" : "orbit");
        return;
      }
      // hover feedback
      const pivot = selectionPivot(store);
      const hnd = pivot && propsRef.current.tool !== "select" ? hitGizmo(view, pivot, propsRef.current.tool, x, y) : null;
      const nh = navHit(x, y);
      if (hnd?.axis !== hover.current?.axis || (hnd === null) !== (hover.current === null) || nh !== navHover.current) {
        hover.current = hnd;
        navHover.current = nh;
        dirty.current = true;
      }
      wrap.current!.style.cursor = hnd || nh >= 0 ? "pointer" : "default";
    };

    const onUp = (e: PointerEvent) => {
      if (session.current && session.current.source === "gizmo") finishSession();
      nav.current = null;
      const pd = pending.current;
      pending.current = null;
      if (pd && !pd.moved) {
        const { x, y } = local(e);
        pick(x, y, pd.shift);
      }
    };

    const onLeave = () => {
      mouse.current.inside = false;
      if (hover.current || navHover.current >= 0) { hover.current = null; navHover.current = -1; dirty.current = true; }
    };
    const onEnter = () => (mouse.current.inside = true);

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.shiftKey) {
        const v = viewRef.current!;
        const ps = pixelSize(v, camera.target);
        camera.target = v3.add(camera.target, v3.mul(v.up, -e.deltaY * ps * 0.6));
      } else if (e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 50) {
        camera.dist = Math.max(0.2, Math.min(900, camera.dist * Math.exp(e.deltaY * 0.01)));
      } else camera.dist = Math.max(0.2, Math.min(900, camera.dist * Math.exp(e.deltaY * 0.0011)));
      store.emit();
    };

    // ---------- keyboard
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const view = viewRef.current;
      if (!view) return;
      const s = session.current;
      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) return;

      if (s) {
        e.preventDefault();
        if (k === "escape") { cancelSession(s, store); finishSession(); return; }
        if (k === "enter" || k === " ") { finishSession(); return; }
        if (s.source === "modal" || true) {
          if (k === "x" || k === "y" || k === "z") {
            const ax = "xyz".indexOf(k);
            if (s.axis === ax && s.plane === e.shiftKey) { s.axis = -1; s.plane = false; }
            else { s.axis = ax; s.plane = e.shiftKey; }
            restartBaselines(s, view, mouse.current.x, mouse.current.y);
          } else if (/^[0-9.]$/.test(k)) s.numeric += k;
          else if (k === "-") s.numeric = s.numeric.startsWith("-") ? s.numeric.slice(1) : "-" + s.numeric;
          else if (k === "backspace") s.numeric = s.numeric.slice(0, -1);
          else return;
          updateSession(s, store, view, mouse.current.x, mouse.current.y);
        }
        return;
      }
      if (!mouse.current.inside) return;
      const begin = (m: XMode) => {
        const ss = beginSession(store, view, m, mouse.current.x, mouse.current.y, -1, "modal");
        if (ss) { session.current = ss; ss.info = m; dirty.current = true; updateSession(ss, store, view, mouse.current.x, mouse.current.y); }
      };
      const cmd = (c: ViewCmd) => { e.preventDefault(); viewCommand(store, camera, c); };
      switch (e.code) {
        case "Numpad1": return cmd(e.ctrlKey ? "back" : "front");
        case "Numpad3": return cmd("right");
        case "Numpad7": return cmd("top");
        case "Numpad5": return cmd("persp");
        case "Numpad0": return cmd("reset");
        case "NumpadDecimal": case "Home": return cmd(e.code === "Home" ? "frameAll" : "frameSel");
      }
      if (e.shiftKey && k === "a") { e.preventDefault(); propsRef.current.onAddMenu(mouse.current.x + wrap.current!.getBoundingClientRect().left, mouse.current.y + wrap.current!.getBoundingClientRect().top); return; }
      if (e.shiftKey && k === "d") { e.preventDefault(); if (store.duplicateSelected()) begin("move"); return; }
      if (e.altKey && k === "a") { store.selectAll(false); return; }
      if (e.altKey && k === "h") { store.showAll(); return; }
      switch (k) {
        case "g": begin("move"); break;
        case "r": begin("rotate"); break;
        case "s": begin("scale"); break;
        case "x": case "delete": store.deleteSelected(); break;
        case "a": store.selectAll(true); break;
        case "h": store.hideSelected(); break;
        case ".": cmd("frameSel"); break;
        case "z": propsRef.current.setShading(propsRef.current.shading === "wire" ? "solid" : "wire"); break;
      }
    };

    const el = wrap.current!;
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("pointerenter", onEnter);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    window.addEventListener("keydown", onKey);
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      unsub();
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("pointerenter", onEnter);
      el.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey);
    };
  }, [store, camera]);

  // nav buttons (pan / zoom by dragging)
  const dragBtn = (mode: "pan" | "zoom") => (e: React.PointerEvent) => {
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    let lx = e.clientX, ly = e.clientY;
    const move = (ev: PointerEvent) => {
      const v = viewRef.current;
      if (!v) return;
      const dx = ev.clientX - lx, dy = ev.clientY - ly;
      lx = ev.clientX; ly = ev.clientY;
      if (mode === "pan") {
        const ps = pixelSize(v, camera.target);
        camera.target = v3.add(camera.target, v3.add(v3.mul(v.right, -dx * ps), v3.mul(v.up, dy * ps)));
      } else camera.dist = Math.max(0.2, Math.min(900, camera.dist * Math.exp(dy * 0.01)));
      store.emit();
    };
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  const { shading, setShading, overlays, setOverlays } = props;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-[#3c3c3f]">
      <div className="flex h-[26px] shrink-0 items-center gap-1 bg-[#303030] px-2">
        <div className="flex gap-px">
          <Btn active={shading === "wire"} onClick={() => setShading("wire")} title="Wireframe (Z)">◇ Wire</Btn>
          <Btn active={shading === "solid"} onClick={() => setShading("solid")} title="Solid">● Solid</Btn>
          <Btn active={shading === "material"} onClick={() => setShading("material")} title="Material preview">◐ Material</Btn>
        </div>
        <div className="mx-1 h-4 w-px bg-white/10" />
        <Btn active={overlays.grid} onClick={() => setOverlays({ ...overlays, grid: !overlays.grid })} title="Toggle grid">▦ Grid</Btn>
        <Btn active={overlays.wire} onClick={() => setOverlays({ ...overlays, wire: !overlays.wire })} title="Wireframe overlay">⬡ Edges</Btn>
        <div className="mx-1 h-4 w-px bg-white/10" />
        <Btn onClick={() => viewCommand(store, camera, "frameSel")} title="Frame selected (.)">⌖ Frame</Btn>
        <Btn onClick={() => viewCommand(store, camera, "persp")} title="Toggle perspective / orthographic (Numpad 5)">⧉ Persp/Ortho</Btn>
        <div className="flex-1" />
        <span className="hidden text-[10.5px] text-neutral-500 lg:block">
          MMB / drag: orbit · Shift: pan · Ctrl: zoom · G R S: transform · Shift+A: add
        </span>
      </div>
      <div ref={wrap} tabIndex={0} className="relative min-h-0 flex-1 outline-none">
        <canvas ref={glCanvas} className="absolute inset-0 h-full w-full" />
        <canvas ref={ovCanvas} className="pointer-events-none absolute inset-0 h-full w-full" />
        <div className="absolute right-[18px] top-[116px] flex flex-col items-center gap-1.5">
          <button
            title="Drag to pan"
            onPointerDown={dragBtn("pan")}
            className="flex h-8 w-8 cursor-grab items-center justify-center rounded-full bg-[#2b2b2e]/90 text-[15px] text-neutral-200 ring-1 ring-white/10 hover:bg-[#444]"
          >
            ✋
          </button>
          <button
            title="Drag to zoom"
            onPointerDown={dragBtn("zoom")}
            className="flex h-8 w-8 cursor-ns-resize items-center justify-center rounded-full bg-[#2b2b2e]/90 text-[15px] text-neutral-200 ring-1 ring-white/10 hover:bg-[#444]"
          >
            🔍
          </button>
        </div>
      </div>
    </div>
  );
}
