// Headless integration test of the app logic (no DOM / WebGL).
// npx esbuild scripts/test-app.ts --bundle --platform=node --format=esm --outfile=/tmp/app-test.mjs --external:./core.wasm?url && node /tmp/app-test.mjs
import fs from "node:fs";
import zlib from "node:zlib";
import { Core, setCore } from "../src/engine/core";
import { Store, evaluate } from "../src/engine/scene";
import { defaultCamera, makeView, project } from "../src/engine/camera";
import { buildRtScene, RenderJob } from "../src/engine/pathtrace";
import { beginSession, updateSession } from "../src/engine/transform";

const assert = (c: boolean, m: string) => {
  if (!c) throw new Error("ASSERT FAILED: " + m);
  console.log("ok  -", m);
};
const near = (a: number, b: number, e = 0.02) => Math.abs(a - b) < e;

setCore(await Core.fromBytes(fs.readFileSync(process.cwd() + "/src/engine/core.wasm")));
const store = new Store();
store.loadDemo();
const names = store.state.objects.map((o) => o.name);
console.log("objects:", names.join(", "));
for (const o of store.state.objects) if (o.kind === "mesh") {
  const ev = evaluate(o)!;
  console.log(`  ${o.name.padEnd(7)} verts ${ev.verts} faces ${ev.faces} tris ${ev.tris} mods ${o.modifiers.length}`);
}
assert(evaluate(store.state.objects.find((o) => o.name === "Cube")!)!.faces === 6 * 16, "Cube + subsurf(2) -> 96 quads");

// ---- gizmo move along X
const cam = defaultCamera();
const view = makeView(cam, 1000, 700);
const cube = new Proxy({} as any, { get: (_t, k) => (store.state.objects.find((o) => o.name === "Cube") as any)[k] }) as ReturnType<typeof store.get> & {};
const p0 = [...cube!.loc] as [number, number, number];
const a = project(view, [p0[0] + 1, p0[1], p0[2]])!;
const b = project(view, [p0[0] + 3, p0[1], p0[2]])!;
const s = beginSession(store, view, "move", a[0], a[1], 0, "gizmo")!;
updateSession(s, store, view, b[0], b[1]);
assert(near(cube.loc[0], p0[0] + 2) && near(cube.loc[1], p0[1]) && near(cube.loc[2], p0[2]), `gizmo move X +2 (loc ${cube.loc.map((v) => v.toFixed(2))})`);
store.undo();
assert(near(cube.loc[0], p0[0]), "undo restores location");

// ---- gizmo rotate about Z (point on a ring at 0deg -> 90deg)
const r0 = [...cube.rot];
const ring = (deg: number) => {
  const t = (deg * Math.PI) / 180;
  return project(view, [p0[0] + Math.cos(t) * 1.5, p0[1] + Math.sin(t) * 1.5, p0[2]])!;
};
const rs = beginSession(store, view, "rotate", ring(10)[0], ring(10)[1], 2, "gizmo")!;
updateSession(rs, store, view, ring(100)[0], ring(100)[1]);
assert(near(cube.rot[2], r0[2] + 90, 0.5), `gizmo rotate Z +90 (rot z ${cube.rot[2].toFixed(2)})`);
store.undo();

// ---- modal scale with numeric input
const ss = beginSession(store, view, "scale", 500, 350, -1, "modal")!;
ss.numeric = "2";
updateSession(ss, store, view, 500, 350);
assert(near(cube.scale[0], 2) && near(cube.scale[2], 2), "modal scale numeric '2' -> x2");
store.undo();

// ---- modal move constrained to Y with numeric 1.5
const ms = beginSession(store, view, "move", 500, 350, 1, "modal")!;
ms.numeric = "1.5";
updateSession(ms, store, view, 500, 350);
assert(near(cube.loc[1], p0[1] + 1.5), "modal move Y numeric 1.5");
store.undo();

// ---- add / duplicate / delete / undo
const n0 = store.state.objects.length;
store.addPrimitive("torus");
store.duplicateSelected();
assert(store.state.objects.length === n0 + 2, "add torus + duplicate");
store.deleteSelected();
store.undo();
store.undo();
store.undo();
assert(store.state.objects.length === n0, "undo x3 returns to original object count");

// ---- modifiers
let sph = store.state.objects.find((o) => o.name === "Sphere")!;
store.addModifier(sph, "displace");
store.addModifier(sph, "twist");
store.addModifier(sph, "mirror");
store.addModifier(sph, "array");
store.addModifier(sph, "smooth");
const evs = evaluate(sph)!;
console.log("sphere w/ 5 modifiers: verts", evs.verts, "faces", evs.faces);
assert(evs.faces > 0 && Number.isFinite(evs.bmax[0]), "all modifier types evaluate to finite geometry");
store.applyModifiers(sph);
assert(store.state.objects.find((o) => o.name === "Sphere")!.modifiers.length === 0, "apply modifiers bakes mesh");
store.undo();

// ---- save / load / OBJ
const json = store.serialize();
const st2 = new Store();
st2.deserialize(json);
assert(st2.state.objects.length === store.state.objects.length, `save/load round-trip (${(json.length / 1024).toFixed(0)} KB json)`);
const obj = store.exportOBJ();
assert(obj.split("\n").filter((l) => l.startsWith("f ")).length > 100, "OBJ export has faces");

// ---- render the pristine demo scene with the real pipeline
store.loadDemo();
const W = 480, H = 270, SPP = 24;
const scene = buildRtScene(store.state, cam, W / H);
console.log("rt scene tris:", scene.triCount, "lights:", scene.lights.length / 8);
const job = new RenderJob(scene, W, H, SPP);
const t0 = Date.now();
while (!job.done) job.step(200);
console.log(`path traced ${SPP} spp in ${Date.now() - t0} ms`);
const px = job.pixels();
job.dispose();

const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const raw = Buffer.alloc((W * 4 + 1) * H);
for (let y = 0; y < H; y++) Buffer.from(px.buffer, px.byteOffset + y * W * 4, W * 4).copy(raw, y * (W * 4 + 1) + 1);
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6;
fs.writeFileSync("scripts/render-demo.png", Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
console.log("wrote scripts/render-demo.png\nALL TESTS PASSED");
