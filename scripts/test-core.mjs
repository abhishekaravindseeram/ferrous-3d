// Headless smoke test for the Rust/WASM core: builds a scene, path-traces it, writes a PNG.
// Run:  npx esbuild src/engine/core.ts --bundle --platform=node --format=esm --outfile=/tmp/core.mjs
//       node scripts/test-core.mjs
import fs from "node:fs";
import zlib from "node:zlib";
import { Core } from "/tmp/core.mjs";

const bytes = fs.readFileSync(new URL("../src/engine/core.wasm", import.meta.url));
const core = await Core.fromBytes(bytes);
console.log("wasm bytes:", core.wasmBytes);

const sphere = core.sphere(32, 16, 1);
const sub = core.modifier(core.cube(2), "subsurf", { levels: 3 });
const torus = core.torus(48, 16, 1, 0.3);
console.log("sphere faces", sphere.sizes.length, "subsurf cube faces", sub.sizes.length);

const b = core.buffers(sphere, true, 60);
console.log("sphere tris", b.tris.length / 18, "edges", b.wire.length / 6);
console.log("ray t (expect 4):", core.raycast(core.buffers(core.cube(2), false, 0).tris, [0, -5, 0], [0, 1, 0]));

// ---- world-space triangle soup (stride 19)
const soup = [];
const place = (buf, loc, mat, scale = [1, 1, 1]) => {
  for (let t = 0; t < buf.tris.length / 18; t++) {
    const row = [];
    const n = [];
    for (let c = 0; c < 3; c++) {
      const o = t * 18 + c * 6;
      row.push(buf.tris[o] * scale[0] + loc[0], buf.tris[o + 1] * scale[1] + loc[1], buf.tris[o + 2] * scale[2] + loc[2]);
      n.push(buf.tris[o + 3], buf.tris[o + 4], buf.tris[o + 5]);
    }
    soup.push(...row, ...n, mat);
  }
};
place(core.buffers(core.plane(2), false, 0), [0, 0, 0], 0, [10, 10, 1]);
place(core.buffers(sphere, true, 60), [-0.5, 0, 1], 1);
place(core.buffers(sub, true, 60), [-2.5, 1.2, 1], 2);
place(core.buffers(torus, true, 60), [1.8, -0.8, 0.3], 3);
const mats = new Float32Array([
  0.6, 0.6, 0.62, 0.8, 0, 0, 0, 0,
  0.95, 0.78, 0.45, 0.15, 1, 0, 0, 0,
  0.9, 0.4, 0.15, 0.5, 0, 0, 0, 0,
  0.1, 0.6, 0.7, 0.3, 0, 0, 0, 0,
]);
const sun = [0.405, -0.579, 0.707];
const lights = new Float32Array([1, ...sun, 1.2, 1.15, 1.05, 0.03, 0, 3, -3, 4.5, 10, 8.5, 7, 0.2]);
const cam = new Float32Array([5.5, -6.5, 3.6, -0.3, 0, 0.7, 0, 0, 1, 40]);
const env = new Float32Array([0.35, 0.5, 0.75, 0.8, 0.85, 0.95, 0.25, 0.25, 0.28, 0.6, 1, 5]);
const W = 480, H = 270, SPP = 24;
const t0 = Date.now();
core.rtSetup(new Float32Array(soup), mats, lights, cam, env, W, H);
console.log("setup ms", Date.now() - t0, "tris", soup.length / 19);
const t1 = Date.now();
for (let s = 0; s < SPP; s++) core.rtRows(0, H, s);
console.log(`render ${SPP}spp ms`, Date.now() - t1);
const px = core.rtPixels();
let lo=255, hi=0; for (let y=Math.floor(H*0.55); y<H; y++) for (let x=0;x<W;x++){ const v=px[(y*W+x)*4+1]; lo=Math.min(lo,v); hi=Math.max(hi,v);} console.log('lower-half green min/max', lo, hi);
core.rtFree();

// ---- PNG writer
const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const x of buf) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const raw = Buffer.alloc((W * 4 + 1) * H);
for (let y = 0; y < H; y++) {
  raw[y * (W * 4 + 1)] = 0;
  Buffer.from(px.buffer, px.byteOffset + y * W * 4, W * 4).copy(raw, y * (W * 4 + 1) + 1);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw)),
  chunk("IEND", Buffer.alloc(0)),
]);
fs.writeFileSync("/tmp/render.png", png);
console.log("wrote /tmp/render.png");

// ---- diagnostics: black pixels (NaN would tonemap to 0) and shadow contrast
let black = 0;
for (let i = 0; i < W * H; i++) if (px[i * 4] === 0 && px[i * 4 + 1] === 0 && px[i * 4 + 2] === 0) black++;
console.log("pure-black pixels:", black, "of", W * H);
