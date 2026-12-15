//! Polygon mesh data structure, primitives, modifiers and GPU buffer builders.
use crate::math::*;
use std::collections::HashMap;
use std::f32::consts::{PI, TAU};
use std::hash::{BuildHasherDefault, Hasher};

// ---------------------------------------------------------------- hashing
#[derive(Default)]
pub struct Fx(u64);
impl Hasher for Fx {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.write_u64(b as u64);
        }
    }
    fn write_u64(&mut self, i: u64) {
        self.0 = (self.0.rotate_left(5) ^ i).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
}
pub type FxMap<K, V> = HashMap<K, V, BuildHasherDefault<Fx>>;

#[inline]
fn ekey(a: u32, b: u32) -> u64 {
    let (lo, hi) = if a < b { (a, b) } else { (b, a) };
    ((lo as u64) << 32) | hi as u64
}

// ---------------------------------------------------------------- mesh
/// Polygon mesh: arbitrary n-gons stored as (sizes, flat index list).
#[derive(Clone, Default)]
pub struct Mesh {
    pub p: Vec<V3>,
    pub sizes: Vec<u32>,
    pub idx: Vec<u32>,
}

impl Mesh {
    pub fn face(&mut self, f: &[u32]) {
        self.sizes.push(f.len() as u32);
        self.idx.extend_from_slice(f);
    }
    pub fn offsets(&self) -> Vec<usize> {
        let mut o = Vec::with_capacity(self.sizes.len() + 1);
        let mut acc = 0usize;
        o.push(0);
        for &s in &self.sizes {
            acc += s as usize;
            o.push(acc);
        }
        o
    }
    /// Guard against malformed input coming over the FFI boundary.
    pub fn is_valid(&self) -> bool {
        let total: usize = self.sizes.iter().map(|&s| s as usize).sum();
        total == self.idx.len()
            && self.sizes.iter().all(|&s| s >= 3)
            && self.idx.iter().all(|&i| (i as usize) < self.p.len())
    }
    pub fn tri_count(&self) -> usize {
        self.sizes.iter().map(|&s| (s as usize).saturating_sub(2)).sum()
    }
    pub fn bounds(&self) -> (V3, V3) {
        let mut lo = V3::splat(f32::INFINITY);
        let mut hi = V3::splat(f32::NEG_INFINITY);
        for &q in &self.p {
            lo = lo.min(q);
            hi = hi.max(q);
        }
        if self.p.is_empty() {
            (V3::ZERO, V3::ZERO)
        } else {
            (lo, hi)
        }
    }
}

/// Un-normalised Newell normal (length ~ 2 * area).
fn newell(m: &Mesh, s: usize, e: usize) -> V3 {
    let mut n = V3::ZERO;
    let c = e - s;
    for k in 0..c {
        let a = m.p[m.idx[s + k] as usize];
        let b = m.p[m.idx[s + (k + 1) % c] as usize];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    n
}

pub fn vertex_normals(m: &Mesh) -> Vec<V3> {
    let off = m.offsets();
    let mut n = vec![V3::ZERO; m.p.len()];
    for f in 0..m.sizes.len() {
        let fnr = newell(m, off[f], off[f + 1]);
        for k in off[f]..off[f + 1] {
            n[m.idx[k] as usize] += fnr;
        }
    }
    n.iter().map(|v| v.norm()).collect()
}

pub fn unique_edges(m: &Mesh) -> Vec<(u32, u32)> {
    let off = m.offsets();
    let mut keys: Vec<u64> = Vec::with_capacity(m.idx.len());
    for f in 0..m.sizes.len() {
        let s = off[f];
        let c = off[f + 1] - s;
        for k in 0..c {
            keys.push(ekey(m.idx[s + k], m.idx[s + (k + 1) % c]));
        }
    }
    keys.sort_unstable();
    keys.dedup();
    keys.into_iter().map(|k| ((k >> 32) as u32, (k & 0xffff_ffff) as u32)).collect()
}

// ---------------------------------------------------------------- primitives
pub fn cube(size: f32) -> Mesh {
    let s = size * 0.5;
    let mut m = Mesh::default();
    for &z in &[-s, s] {
        // order: (-,-) (+,-) (+,+) (-,+)
        m.p.push(v3(-s, -s, z));
        m.p.push(v3(s, -s, z));
        m.p.push(v3(s, s, z));
        m.p.push(v3(-s, s, z));
    }
    m.face(&[0, 3, 2, 1]); // bottom
    m.face(&[4, 5, 6, 7]); // top
    m.face(&[0, 1, 5, 4]); // front  (-Y)
    m.face(&[2, 3, 7, 6]); // back   (+Y)
    m.face(&[3, 0, 4, 7]); // left   (-X)
    m.face(&[1, 2, 6, 5]); // right  (+X)
    m
}

pub fn grid(n: u32, size: f32) -> Mesh {
    let n = n.clamp(1, 256);
    let mut m = Mesh::default();
    let h = size * 0.5;
    for j in 0..=n {
        for i in 0..=n {
            let x = -h + size * i as f32 / n as f32;
            let y = -h + size * j as f32 / n as f32;
            m.p.push(v3(x, y, 0.0));
        }
    }
    let w = n + 1;
    for j in 0..n {
        for i in 0..n {
            let a = j * w + i;
            m.face(&[a, a + 1, a + w + 1, a + w]);
        }
    }
    m
}

pub fn uv_sphere(segs: u32, rings: u32, r: f32) -> Mesh {
    let segs = segs.clamp(3, 256);
    let rings = rings.clamp(2, 256);
    let mut m = Mesh::default();
    m.p.push(v3(0.0, 0.0, r));
    for j in 1..rings {
        let phi = PI * j as f32 / rings as f32;
        let (z, rr) = (r * phi.cos(), r * phi.sin());
        for i in 0..segs {
            let th = TAU * i as f32 / segs as f32;
            m.p.push(v3(rr * th.cos(), rr * th.sin(), z));
        }
    }
    let bottom = m.p.len() as u32;
    m.p.push(v3(0.0, 0.0, -r));
    let ring = |j: u32, i: u32| 1 + (j - 1) * segs + (i % segs);
    for i in 0..segs {
        m.face(&[0, ring(1, i), ring(1, i + 1)]);
    }
    for j in 1..rings - 1 {
        for i in 0..segs {
            let (a, b, c, d) = (ring(j, i), ring(j, i + 1), ring(j + 1, i + 1), ring(j + 1, i));
            m.face(&[a, d, c, b]);
        }
    }
    for i in 0..segs {
        m.face(&[ring(rings - 1, i + 1), ring(rings - 1, i), bottom]);
    }
    m
}

pub fn cone(n: u32, r1: f32, r2: f32, depth: f32) -> Mesh {
    let n = n.clamp(3, 256);
    let h = depth * 0.5;
    let mut m = Mesh::default();
    for i in 0..n {
        let t = TAU * i as f32 / n as f32;
        m.p.push(v3(r1 * t.cos(), r1 * t.sin(), -h));
    }
    if r2 > 1e-5 {
        for i in 0..n {
            let t = TAU * i as f32 / n as f32;
            m.p.push(v3(r2 * t.cos(), r2 * t.sin(), h));
        }
        for i in 0..n {
            let j = (i + 1) % n;
            m.face(&[i, j, n + j, n + i]);
        }
        let top: Vec<u32> = (n..2 * n).collect();
        m.face(&top);
    } else {
        m.p.push(v3(0.0, 0.0, h));
        for i in 0..n {
            m.face(&[i, (i + 1) % n, n]);
        }
    }
    let bot: Vec<u32> = (0..n).rev().collect();
    m.face(&bot);
    m
}

pub fn torus(maj: u32, min: u32, big_r: f32, small_r: f32) -> Mesh {
    let maj = maj.clamp(3, 256);
    let min = min.clamp(3, 256);
    let mut m = Mesh::default();
    for i in 0..maj {
        let u = TAU * i as f32 / maj as f32;
        for j in 0..min {
            let v = TAU * j as f32 / min as f32;
            let rr = big_r + small_r * v.cos();
            m.p.push(v3(rr * u.cos(), rr * u.sin(), small_r * v.sin()));
        }
    }
    let id = |i: u32, j: u32| (i % maj) * min + (j % min);
    for i in 0..maj {
        for j in 0..min {
            m.face(&[id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)]);
        }
    }
    m
}

pub fn ico_sphere(sub: u32, r: f32) -> Mesh {
    let t = (1.0 + 5f32.sqrt()) * 0.5;
    let base = [
        (-1.0, t, 0.0),
        (1.0, t, 0.0),
        (-1.0, -t, 0.0),
        (1.0, -t, 0.0),
        (0.0, -1.0, t),
        (0.0, 1.0, t),
        (0.0, -1.0, -t),
        (0.0, 1.0, -t),
        (t, 0.0, -1.0),
        (t, 0.0, 1.0),
        (-t, 0.0, -1.0),
        (-t, 0.0, 1.0),
    ];
    let mut p: Vec<V3> = base.iter().map(|&(x, y, z)| v3(x, y, z).norm()).collect();
    let mut tris: Vec<[u32; 3]> = vec![
        [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
        [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
        [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
        [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
    ];
    for _ in 0..sub.min(6) {
        let mut cache: FxMap<u64, u32> = FxMap::default();
        let mut next = Vec::with_capacity(tris.len() * 4);
        for t in &tris {
            let mut mid = [0u32; 3];
            for k in 0..3 {
                let (a, b) = (t[k], t[(k + 1) % 3]);
                mid[k] = *cache.entry(ekey(a, b)).or_insert_with(|| {
                    let q = ((p[a as usize] + p[b as usize]) * 0.5).norm();
                    p.push(q);
                    (p.len() - 1) as u32
                });
            }
            next.push([t[0], mid[0], mid[2]]);
            next.push([t[1], mid[1], mid[0]]);
            next.push([t[2], mid[2], mid[1]]);
            next.push([mid[0], mid[1], mid[2]]);
        }
        tris = next;
    }
    let mut m = Mesh::default();
    m.p = p.into_iter().map(|q| q * r).collect();
    for t in tris {
        m.face(&t);
    }
    m
}

// ---------------------------------------------------------------- modifiers
/// Catmull-Clark subdivision surface (works on any n-gon mesh, outputs quads).
pub fn catmull_clark(m: &Mesh) -> Mesh {
    let nv = m.p.len();
    let nf = m.sizes.len();
    let off = m.offsets();

    // face points
    let mut fp: Vec<V3> = Vec::with_capacity(nf);
    for f in 0..nf {
        let s = &m.idx[off[f]..off[f + 1]];
        let mut c = V3::ZERO;
        for &v in s {
            c += m.p[v as usize];
        }
        fp.push(c * (1.0 / s.len() as f32));
    }

    // edges
    let mut emap: FxMap<u64, u32> = FxMap::default();
    let mut ev: Vec<(u32, u32)> = Vec::new();
    let mut ef: Vec<[u32; 2]> = Vec::new();
    let mut ec: Vec<u32> = Vec::new();
    let mut fe = vec![0u32; m.idx.len()];
    for f in 0..nf {
        let (s, e) = (off[f], off[f + 1]);
        let n = e - s;
        for k in 0..n {
            let a = m.idx[s + k];
            let b = m.idx[s + (k + 1) % n];
            let id = *emap.entry(ekey(a, b)).or_insert_with(|| {
                ev.push((a, b));
                ef.push([0, 0]);
                ec.push(0);
                (ev.len() - 1) as u32
            }) as usize;
            if ec[id] < 2 {
                ef[id][ec[id] as usize] = f as u32;
            }
            ec[id] += 1;
            fe[s + k] = id as u32;
        }
    }
    let ne = ev.len();

    // edge points
    let mut ep: Vec<V3> = Vec::with_capacity(ne);
    for e in 0..ne {
        let (a, b) = (m.p[ev[e].0 as usize], m.p[ev[e].1 as usize]);
        if ec[e] == 2 {
            ep.push((a + b + fp[ef[e][0] as usize] + fp[ef[e][1] as usize]) * 0.25);
        } else {
            ep.push((a + b) * 0.5);
        }
    }

    // updated original vertices
    let mut fsum = vec![V3::ZERO; nv];
    let mut fcnt = vec![0u32; nv];
    let mut esum = vec![V3::ZERO; nv];
    let mut ecnt = vec![0u32; nv];
    let mut bsum = vec![V3::ZERO; nv];
    let mut bcnt = vec![0u32; nv];
    for f in 0..nf {
        for k in off[f]..off[f + 1] {
            let v = m.idx[k] as usize;
            fsum[v] += fp[f];
            fcnt[v] += 1;
        }
    }
    for e in 0..ne {
        let (a, b) = (ev[e].0 as usize, ev[e].1 as usize);
        let mid = (m.p[a] + m.p[b]) * 0.5;
        esum[a] += mid;
        esum[b] += mid;
        ecnt[a] += 1;
        ecnt[b] += 1;
        if ec[e] != 2 {
            bsum[a] += m.p[b];
            bsum[b] += m.p[a];
            bcnt[a] += 1;
            bcnt[b] += 1;
        }
    }
    let mut out = Mesh::default();
    out.p.reserve(nv + nf + ne);
    for v in 0..nv {
        let p = m.p[v];
        let np = if ecnt[v] == 0 || fcnt[v] == 0 {
            p
        } else if bcnt[v] == 0 {
            let n = ecnt[v] as f32;
            let f = fsum[v] / fcnt[v] as f32;
            let r = esum[v] / n;
            (f + r * 2.0 + p * (n - 3.0)) / n
        } else if bcnt[v] == 2 {
            (p * 6.0 + bsum[v]) * 0.125
        } else {
            p
        };
        out.p.push(np);
    }
    out.p.extend_from_slice(&fp);
    out.p.extend_from_slice(&ep);

    out.sizes.reserve(m.idx.len());
    out.idx.reserve(m.idx.len() * 4);
    for f in 0..nf {
        let (s, e) = (off[f], off[f + 1]);
        let n = e - s;
        for k in 0..n {
            let v = m.idx[s + k];
            let e_next = fe[s + k];
            let e_prev = fe[s + (k + n - 1) % n];
            out.face(&[v, (nv + nf) as u32 + e_next, (nv + f) as u32, (nv + nf) as u32 + e_prev]);
        }
    }
    out
}

pub fn subdivide(m: &Mesh, levels: u32) -> Mesh {
    let mut cur = m.clone();
    for _ in 0..levels.min(6) {
        let est: usize = cur.sizes.iter().map(|&s| s as usize).sum();
        if est > 400_000 {
            break; // keep the browser responsive
        }
        cur = catmull_clark(&cur);
    }
    cur
}

pub fn mirror(m: &Mesh, axis: usize, merge: f32) -> Mesh {
    let nv = m.p.len();
    let mut out = m.clone();
    let mut map = vec![0u32; nv];
    for i in 0..nv {
        let mut q = m.p[i];
        let c = q.get(axis);
        if c.abs() <= merge {
            map[i] = i as u32;
            out.p[i].set(axis, 0.0);
        } else {
            q.set(axis, -c);
            map[i] = out.p.len() as u32;
            out.p.push(q);
        }
    }
    let off = m.offsets();
    for f in 0..m.sizes.len() {
        let s = &m.idx[off[f]..off[f + 1]];
        if s.iter().all(|&v| map[v as usize] == v) {
            continue; // face lies in the mirror plane
        }
        let r: Vec<u32> = s.iter().rev().map(|&v| map[v as usize]).collect();
        out.face(&r);
    }
    out
}

pub fn array(m: &Mesh, count: u32, rel: V3) -> Mesh {
    let count = count.clamp(1, 128);
    let (lo, hi) = m.bounds();
    let step = (hi - lo) * rel;
    let mut out = Mesh::default();
    let nv = m.p.len() as u32;
    for c in 0..count {
        let o = step * c as f32;
        out.p.extend(m.p.iter().map(|&q| q + o));
        out.sizes.extend_from_slice(&m.sizes);
        out.idx.extend(m.idx.iter().map(|&i| i + c * nv));
        if out.idx.len() > 1_000_000 {
            break;
        }
    }
    out
}

fn hash3(x: i32, y: i32, z: i32) -> f32 {
    let mut h = (x as u32).wrapping_mul(0x8da6_b343)
        ^ (y as u32).wrapping_mul(0xd816_3841)
        ^ (z as u32).wrapping_mul(0xcb1a_b31f);
    h ^= h >> 13;
    h = h.wrapping_mul(0x85eb_ca6b);
    h ^= h >> 16;
    (h & 0xff_ffff) as f32 / 16_777_215.0 * 2.0 - 1.0
}

fn vnoise(p: V3) -> f32 {
    let (fx, fy, fz) = (p.x.floor(), p.y.floor(), p.z.floor());
    let (ix, iy, iz) = (fx as i32, fy as i32, fz as i32);
    let fade = |t: f32| t * t * (3.0 - 2.0 * t);
    let (u, v, w) = (fade(p.x - fx), fade(p.y - fy), fade(p.z - fz));
    let l = |a: f32, b: f32, t: f32| a + (b - a) * t;
    let c = |dx, dy, dz| hash3(ix + dx, iy + dy, iz + dz);
    let x00 = l(c(0, 0, 0), c(1, 0, 0), u);
    let x10 = l(c(0, 1, 0), c(1, 1, 0), u);
    let x01 = l(c(0, 0, 1), c(1, 0, 1), u);
    let x11 = l(c(0, 1, 1), c(1, 1, 1), u);
    l(l(x00, x10, v), l(x01, x11, v), w)
}

fn fbm(p: V3) -> f32 {
    (vnoise(p) * 0.5 + vnoise(p * 2.03) * 0.25 + vnoise(p * 4.1) * 0.125) / 0.875
}

pub fn displace(m: &mut Mesh, strength: f32, scale: f32, offset: f32) {
    let n = vertex_normals(m);
    let o = v3(offset, offset * 0.7, offset * 1.3);
    for i in 0..m.p.len() {
        let q = m.p[i];
        let d = fbm(q * scale + o);
        m.p[i] = q + n[i] * (d * strength);
    }
}

pub fn twist(m: &mut Mesh, axis: usize, angle_deg: f32) {
    let (lo, hi) = m.bounds();
    let (a0, a1) = (lo.get(axis), hi.get(axis));
    let ext = (a1 - a0).max(1e-6);
    let (ua, va) = ((axis + 1) % 3, (axis + 2) % 3);
    let ang = angle_deg.to_radians();
    for q in m.p.iter_mut() {
        let t = (q.get(axis) - a0) / ext - 0.5;
        let a = t * ang;
        let (s, c) = a.sin_cos();
        let (u, v) = (q.get(ua), q.get(va));
        q.set(ua, u * c - v * s);
        q.set(va, u * s + v * c);
    }
}

pub fn smooth(m: &mut Mesh, iters: u32, factor: f32) {
    let edges = unique_edges(m);
    for _ in 0..iters.min(100) {
        let mut sum = vec![V3::ZERO; m.p.len()];
        let mut cnt = vec![0u32; m.p.len()];
        for &(a, b) in &edges {
            sum[a as usize] += m.p[b as usize];
            sum[b as usize] += m.p[a as usize];
            cnt[a as usize] += 1;
            cnt[b as usize] += 1;
        }
        for i in 0..m.p.len() {
            if cnt[i] > 0 {
                let avg = sum[i] / cnt[i] as f32;
                m.p[i] = m.p[i].lerp(avg, factor);
            }
        }
    }
}

// ---------------------------------------------------------------- buffers
/// Triangulated, per-corner shaded buffer: [px py pz nx ny nz] * 3 * tris.
/// `smooth=false` gives flat shading; otherwise normals are averaged over
/// neighbouring faces whose normals are within the angle threshold.
pub fn render_buf(m: &Mesh, smooth: bool, cos_thr: f32) -> Vec<f32> {
    let off = m.offsets();
    let nf = m.sizes.len();
    let fraw: Vec<V3> = (0..nf).map(|f| newell(m, off[f], off[f + 1])).collect();
    let fnrm: Vec<V3> = fraw.iter().map(|n| n.norm()).collect();

    // vertex -> faces (CSR)
    let (mut vstart, mut vfaces) = (Vec::new(), Vec::new());
    if smooth {
        vstart = vec![0u32; m.p.len() + 1];
        for &i in &m.idx {
            vstart[i as usize + 1] += 1;
        }
        for i in 0..m.p.len() {
            vstart[i + 1] += vstart[i];
        }
        vfaces = vec![0u32; m.idx.len()];
        let mut fill = vstart.clone();
        for f in 0..nf {
            for k in off[f]..off[f + 1] {
                let v = m.idx[k] as usize;
                vfaces[fill[v] as usize] = f as u32;
                fill[v] += 1;
            }
        }
    }

    let mut out: Vec<f32> = Vec::with_capacity(m.tri_count() * 18);
    let mut cn: Vec<V3> = Vec::new();
    for f in 0..nf {
        let (s, e) = (off[f], off[f + 1]);
        cn.clear();
        for k in s..e {
            let n = if smooth {
                let v = m.idx[k] as usize;
                let mut acc = V3::ZERO;
                for t in vstart[v]..vstart[v + 1] {
                    let g = vfaces[t as usize] as usize;
                    if fnrm[g].dot(fnrm[f]) >= cos_thr {
                        acc += fraw[g];
                    }
                }
                let a = acc.norm();
                if a == V3::ZERO {
                    fnrm[f]
                } else {
                    a
                }
            } else {
                fnrm[f]
            };
            cn.push(n);
        }
        let c = e - s;
        for k in 1..c - 1 {
            for &q in &[0usize, k, k + 1] {
                let p = m.p[m.idx[s + q] as usize];
                let n = cn[q];
                out.extend_from_slice(&[p.x, p.y, p.z, n.x, n.y, n.z]);
            }
        }
    }
    out
}

pub fn wire_buf(m: &Mesh) -> Vec<f32> {
    let edges = unique_edges(m);
    let mut out = Vec::with_capacity(edges.len() * 6);
    for (a, b) in edges {
        let (p, q) = (m.p[a as usize], m.p[b as usize]);
        out.extend_from_slice(&[p.x, p.y, p.z, q.x, q.y, q.z]);
    }
    out
}

/// Nearest ray/triangle hit against a render buffer (two-sided). Returns -1 on miss.
pub fn raycast(buf: &[f32], o: V3, d: V3) -> f32 {
    let mut best = f32::INFINITY;
    let at = |i: usize| v3(buf[i], buf[i + 1], buf[i + 2]);
    for t in 0..buf.len() / 18 {
        let b = t * 18;
        let (v0, v1, v2) = (at(b), at(b + 6), at(b + 12));
        let (e1, e2) = (v1 - v0, v2 - v0);
        let p = d.cross(e2);
        let det = e1.dot(p);
        if det.abs() < 1e-12 {
            continue;
        }
        let inv = 1.0 / det;
        let s = o - v0;
        let u = s.dot(p) * inv;
        if !(0.0..=1.0).contains(&u) {
            continue;
        }
        let q = s.cross(e1);
        let v = d.dot(q) * inv;
        if v < 0.0 || u + v > 1.0 {
            continue;
        }
        let tt = e2.dot(q) * inv;
        if tt > 1e-5 && tt < best {
            best = tt;
        }
    }
    if best.is_finite() {
        best
    } else {
        -1.0
    }
}

// ---------------------------------------------------------------- tests
#[cfg(test)]
mod tests {
    use super::*;

    /// Signed volume via the divergence theorem; > 0 means outward-facing winding.
    fn volume(m: &Mesh) -> f32 {
        let off = m.offsets();
        let mut vol = 0.0;
        for f in 0..m.sizes.len() {
            let s = &m.idx[off[f]..off[f + 1]];
            for k in 1..s.len() - 1 {
                let (a, b, c) = (m.p[s[0] as usize], m.p[s[k] as usize], m.p[s[k + 1] as usize]);
                vol += a.dot(b.cross(c)) / 6.0;
            }
        }
        vol
    }

    #[test]
    fn primitives_are_outward() {
        let all = [
            ("cube", cube(2.0)),
            ("sphere", uv_sphere(16, 8, 1.0)),
            ("ico", ico_sphere(2, 1.0)),
            ("cylinder", cone(16, 1.0, 1.0, 2.0)),
            ("cone", cone(16, 1.0, 0.0, 2.0)),
            ("frustum", cone(16, 1.0, 0.5, 2.0)),
            ("torus", torus(24, 12, 1.0, 0.3)),
        ];
        for (name, m) in all.iter() {
            assert!(m.is_valid(), "{name} invalid");
            assert!(volume(m) > 0.0, "{name} winding is inside-out ({})", volume(m));
        }
        assert!((volume(&cube(2.0)) - 8.0).abs() < 1e-4);
    }

    #[test]
    fn catmull_clark_shrinks_cube_and_stays_valid() {
        let c = cube(2.0);
        let s = subdivide(&c, 2);
        assert!(s.is_valid());
        assert_eq!(s.sizes.len(), 6 * 16);
        let v = volume(&s);
        assert!(v > 0.0 && v < 8.0, "volume {v}");
        // limit surface of a cube subdivided is roughly a rounded cube
        let (lo, hi) = s.bounds();
        assert!(hi.x < 1.0 && lo.x > -1.0);
    }

    #[test]
    fn mirror_and_array() {
        let mut c = cube(2.0);
        for q in c.p.iter_mut() {
            q.x += 1.0; // x in [0, 2]
        }
        let m = mirror(&c, 0, 1e-4);
        assert!(m.is_valid());
        assert_eq!(m.p.len(), 12); // 8 + 4 mirrored (4 verts already on plane)
        let a = array(&c, 3, v3(1.0, 0.0, 0.0));
        assert_eq!(a.p.len(), 24);
        assert!(a.is_valid());
    }

    #[test]
    fn raycast_hits_cube() {
        let b = render_buf(&cube(2.0), false, 1.0);
        let t = raycast(&b, v3(0.0, -5.0, 0.0), v3(0.0, 1.0, 0.0));
        assert!((t - 4.0).abs() < 1e-4, "t={t}");
        assert!(raycast(&b, v3(5.0, -5.0, 0.0), v3(0.0, 1.0, 0.0)) < 0.0);
    }
}
