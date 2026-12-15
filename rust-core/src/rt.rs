//! Tiny progressive path tracer ("Ferrous Cycles-lite").
//! BVH accelerated, next-event estimation for sun/point lights, diffuse +
//! metallic/fresnel-specular materials, emission and a procedural sky.
use crate::math::*;
use core::cmp::Ordering;
use std::f32::consts::{PI, TAU};

const FLOATS_PER_TRI: usize = 19;
const FLOATS_PER_MAT: usize = 8;
const FLOATS_PER_LIGHT: usize = 8;

#[derive(Clone, Copy)]
struct Node {
    bmin: V3,
    bmax: V3,
    a: u32, // leaf: first tri, inner: left child (right = left + 1)
    n: u32, // leaf: tri count, inner: 0
}

#[derive(Clone, Copy)]
struct Tri {
    v0: V3,
    e1: V3,
    e2: V3,
}

#[derive(Clone, Copy)]
struct Shade {
    n0: V3,
    n1: V3,
    n2: V3,
    mat: u32,
}

#[derive(Clone, Copy)]
struct Mat {
    col: V3,
    rough: f32,
    metal: f32,
    emit: f32,
}

#[derive(Clone, Copy)]
struct Light {
    sun: bool,
    pos: V3, // point: position, sun: unit direction towards the sun
    col: V3,
    radius: f32, // point: sphere radius, sun: angular radius (rad)
}

pub struct Rt {
    pub w: usize,
    pub h: usize,
    tris: Vec<Tri>,
    shade: Vec<Shade>,
    nodes: Vec<Node>,
    mats: Vec<Mat>,
    lights: Vec<Light>,
    eye: V3,
    fwd: V3,
    right: V3,
    up: V3,
    tan_half: f32,
    sky_top: V3,
    sky_hor: V3,
    sky_gnd: V3,
    exposure: f32,
    max_depth: u32,
    sun_disc: Option<(V3, V3, f32)>, // dir, radiance, cos(angular radius)
    accum: Vec<f32>,
    pub pixels: Vec<u8>,
}

struct Rng(u32);
impl Rng {
    fn new(x: u32, y: u32, s: u32) -> Rng {
        let mut h = x.wrapping_mul(1973) ^ y.wrapping_mul(9277) ^ s.wrapping_mul(26699) ^ 0x9e37_79b9;
        h = (h ^ 61) ^ (h >> 16);
        h = h.wrapping_mul(9);
        h ^= h >> 4;
        h = h.wrapping_mul(0x27d4_eb2d);
        h ^= h >> 15;
        Rng(h | 1)
    }
    #[inline]
    fn next(&mut self) -> u32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        x
    }
    #[inline]
    fn f(&mut self) -> f32 {
        (self.next() >> 8) as f32 * (1.0 / 16_777_216.0)
    }
    fn in_sphere(&mut self) -> V3 {
        for _ in 0..16 {
            let v = v3(self.f() * 2.0 - 1.0, self.f() * 2.0 - 1.0, self.f() * 2.0 - 1.0);
            if v.dot(v) <= 1.0 {
                return v;
            }
        }
        V3::ZERO
    }
    fn on_sphere(&mut self) -> V3 {
        let z = self.f() * 2.0 - 1.0;
        let t = self.f() * TAU;
        let r = (1.0 - z * z).max(0.0).sqrt();
        v3(r * t.cos(), r * t.sin(), z)
    }
}

fn basis(n: V3) -> (V3, V3) {
    let a = if n.x.abs() > 0.9 { v3(0.0, 1.0, 0.0) } else { v3(1.0, 0.0, 0.0) };
    let t = n.cross(a).norm();
    (t, n.cross(t))
}

fn cos_hemisphere(n: V3, r1: f32, r2: f32) -> V3 {
    let r = r1.sqrt();
    let phi = TAU * r2;
    let (t, b) = basis(n);
    (t * (r * phi.cos()) + b * (r * phi.sin()) + n * (1.0 - r1).max(0.0).sqrt()).norm()
}

#[inline]
fn reflect(d: V3, n: V3) -> V3 {
    d - n * (2.0 * d.dot(n))
}

#[inline]
fn tri_hit(t: &Tri, o: V3, d: V3) -> Option<(f32, f32, f32)> {
    let p = d.cross(t.e2);
    let det = t.e1.dot(p);
    if det.abs() < 1e-14 {
        return None;
    }
    let inv = 1.0 / det;
    let s = o - t.v0;
    let u = s.dot(p) * inv;
    if !(0.0..=1.0).contains(&u) {
        return None;
    }
    let q = s.cross(t.e1);
    let v = d.dot(q) * inv;
    if v < 0.0 || u + v > 1.0 {
        return None;
    }
    Some((t.e2.dot(q) * inv, u, v))
}

#[inline]
fn box_hit(n: &Node, o: V3, inv: V3, tmax: f32) -> bool {
    let t1 = (n.bmin - o) * inv;
    let t2 = (n.bmax - o) * inv;
    let tmin = t1.x.min(t2.x).max(t1.y.min(t2.y)).max(t1.z.min(t2.z)).max(0.0);
    let tmx = t1.x.max(t2.x).min(t1.y.max(t2.y)).min(t1.z.max(t2.z)) * 1.000_001;
    tmx >= tmin && tmin < tmax
}

fn build_bvh(tris: &[Tri]) -> (Vec<Node>, Vec<u32>) {
    let n = tris.len();
    let mut order: Vec<u32> = (0..n as u32).collect();
    let bounds: Vec<(V3, V3)> = tris
        .iter()
        .map(|t| {
            let (a, b, c) = (t.v0, t.v0 + t.e1, t.v0 + t.e2);
            (a.min(b).min(c), a.max(b).max(c))
        })
        .collect();
    let cent: Vec<V3> = bounds.iter().map(|&(lo, hi)| (lo + hi) * 0.5).collect();
    let empty = Node { bmin: V3::ZERO, bmax: V3::ZERO, a: 0, n: 0 };
    let mut nodes = vec![empty];
    if n == 0 {
        return (nodes, order);
    }
    let mut stack = vec![(0usize, 0usize, n)];
    while let Some((ni, s, e)) = stack.pop() {
        let mut lo = V3::splat(f32::INFINITY);
        let mut hi = V3::splat(f32::NEG_INFINITY);
        let mut clo = lo;
        let mut chi = hi;
        for &t in &order[s..e] {
            let (bl, bh) = bounds[t as usize];
            lo = lo.min(bl);
            hi = hi.max(bh);
            clo = clo.min(cent[t as usize]);
            chi = chi.max(cent[t as usize]);
        }
        nodes[ni].bmin = lo;
        nodes[ni].bmax = hi;
        let cnt = e - s;
        let ext = chi - clo;
        let axis = if ext.x >= ext.y && ext.x >= ext.z {
            0
        } else if ext.y >= ext.z {
            1
        } else {
            2
        };
        if cnt <= 4 || ext.get(axis) < 1e-9 {
            nodes[ni].a = s as u32;
            nodes[ni].n = cnt as u32;
            continue;
        }
        let half = cnt / 2;
        order[s..e].select_nth_unstable_by(half, |&a, &b| {
            cent[a as usize]
                .get(axis)
                .partial_cmp(&cent[b as usize].get(axis))
                .unwrap_or(Ordering::Equal)
        });
        let l = nodes.len();
        nodes.push(empty);
        nodes.push(empty);
        nodes[ni].a = l as u32;
        nodes[ni].n = 0;
        stack.push((l, s, s + half));
        stack.push((l + 1, s + half, e));
    }
    (nodes, order)
}

struct Hit {
    t: f32,
    tri: usize,
    u: f32,
    v: f32,
}

impl Rt {
    fn closest(&self, o: V3, d: V3) -> Option<Hit> {
        if self.tris.is_empty() {
            return None;
        }
        let inv = v3(1.0 / d.x, 1.0 / d.y, 1.0 / d.z);
        let mut stack = [0u32; 64];
        let mut sp = 1usize;
        let mut best: Option<Hit> = None;
        let mut tmax = f32::INFINITY;
        while sp > 0 {
            sp -= 1;
            let node = &self.nodes[stack[sp] as usize];
            if !box_hit(node, o, inv, tmax) {
                continue;
            }
            if node.n > 0 {
                for i in node.a as usize..(node.a + node.n) as usize {
                    if let Some((t, u, v)) = tri_hit(&self.tris[i], o, d) {
                        if t > 1e-5 && t < tmax {
                            tmax = t;
                            best = Some(Hit { t, tri: i, u, v });
                        }
                    }
                }
            } else if sp < 62 {
                stack[sp] = node.a;
                stack[sp + 1] = node.a + 1;
                sp += 2;
            }
        }
        best
    }

    fn occluded(&self, o: V3, d: V3, tmax: f32) -> bool {
        if self.tris.is_empty() {
            return false;
        }
        let inv = v3(1.0 / d.x, 1.0 / d.y, 1.0 / d.z);
        let mut stack = [0u32; 64];
        let mut sp = 1usize;
        while sp > 0 {
            sp -= 1;
            let node = &self.nodes[stack[sp] as usize];
            if !box_hit(node, o, inv, tmax) {
                continue;
            }
            if node.n > 0 {
                for i in node.a as usize..(node.a + node.n) as usize {
                    if let Some((t, _, _)) = tri_hit(&self.tris[i], o, d) {
                        if t > 1e-5 && t < tmax {
                            return true;
                        }
                    }
                }
            } else if sp < 62 {
                stack[sp] = node.a;
                stack[sp + 1] = node.a + 1;
                sp += 2;
            }
        }
        false
    }

    fn sky(&self, d: V3, disc: bool) -> V3 {
        let z = d.z;
        let mut c = if z >= 0.0 {
            self.sky_hor.lerp(self.sky_top, z.sqrt().min(1.0))
        } else {
            self.sky_hor.lerp(self.sky_gnd, (-z * 3.0).min(1.0))
        };
        if disc {
            if let Some((dir, rad, cos_a)) = self.sun_disc {
                if d.dot(dir) > cos_a {
                    c += rad;
                }
            }
        }
        c
    }

    fn direct(&self, p: V3, n: V3, rng: &mut Rng) -> V3 {
        let mut sum = V3::ZERO;
        for l in &self.lights {
            let (dir, dist, rad) = if l.sun {
                let d = if l.radius > 1e-5 { (l.pos + rng.in_sphere() * l.radius).norm() } else { l.pos };
                (d, f32::INFINITY, l.col)
            } else {
                let target = l.pos + rng.on_sphere() * l.radius;
                let v = target - p;
                let d2 = v.dot(v).max(1e-6);
                let dist = d2.sqrt();
                (v / dist, dist - 1e-3, l.col / d2)
            };
            let c = n.dot(dir);
            if c <= 0.0 {
                continue;
            }
            if self.occluded(p + n * 2e-3, dir, dist) {
                continue;
            }
            sum += rad * c;
        }
        sum
    }

    fn trace(&self, mut o: V3, mut d: V3, rng: &mut Rng) -> V3 {
        let mut thr = V3::ONE;
        let mut rad = V3::ZERO;
        let mut disc = true;
        for depth in 0..self.max_depth {
            let h = match self.closest(o, d) {
                Some(h) => h,
                None => {
                    rad += thr * self.sky(d, disc);
                    break;
                }
            };
            let sh = &self.shade[h.tri];
            let mat = self.mats[sh.mat as usize];
            let w = 1.0 - h.u - h.v;
            let mut n = (sh.n0 * w + sh.n1 * h.u + sh.n2 * h.v).norm();
            let tri = &self.tris[h.tri];
            let ng = tri.e1.cross(tri.e2).norm();
            if n == V3::ZERO {
                n = ng;
            }
            if n.dot(d) > 0.0 {
                n = -n; // two-sided shading
            }
            let p = o + d * h.t;
            rad += thr * mat.col * mat.emit;

            // choose lobe: metallic or fresnel-weighted dielectric specular
            let cosv = (-d.dot(n)).clamp(0.0, 1.0);
            let fres = 0.04 + 0.96 * (1.0 - cosv).powi(5);
            let p_spec = (mat.metal + (1.0 - mat.metal) * fres).clamp(0.0, 1.0);
            if rng.f() < p_spec {
                let a = mat.rough * mat.rough;
                let mut nd = (reflect(d, n) + rng.in_sphere() * a).norm();
                if nd.dot(n) <= 0.0 {
                    nd = reflect(nd, n);
                }
                let tint = V3::ONE.lerp(mat.col, mat.metal);
                thr = thr * tint;
                d = nd;
                disc = true;
            } else {
                rad += thr * mat.col * self.direct(p, n, rng);
                thr = thr * mat.col;
                d = cos_hemisphere(n, rng.f(), rng.f());
                disc = false;
            }
            o = p + n * 1e-3;
            if depth >= 3 {
                let q = thr.max_comp().clamp(0.1, 0.95);
                if rng.f() > q {
                    break;
                }
                thr = thr / q;
            }
        }
        rad
    }
}

fn tonemap(x: f32) -> u8 {
    // ACES filmic (Narkowicz) + display gamma
    let x = x.max(0.0);
    let a = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
    (a.clamp(0.0, 1.0).powf(1.0 / 2.2) * 255.0 + 0.5) as u8
}

// ---------------------------------------------------------------- public API
/// Layouts (all f32):
///   tris   : 19 floats  v0 v1 v2 n0 n1 n2 mat
///   mats   : 8 floats   r g b rough metal emission - -
///   lights : 8 floats   kind(0 point,1 sun) x y z  r g b  radius
///   cam    : 10 floats  eye target up fov_deg
///   env    : 12 floats  top(3) horizon(3) ground(3) strength exposure max_depth
pub fn setup(
    tri_data: &[f32],
    mat_data: &[f32],
    light_data: &[f32],
    cam: &[f32],
    env: &[f32],
    w: usize,
    h: usize,
) -> Rt {
    let nt = tri_data.len() / FLOATS_PER_TRI;
    let g3 = |s: &[f32], i: usize| v3(s[i], s[i + 1], s[i + 2]);
    let mut tris = Vec::with_capacity(nt);
    let mut shade = Vec::with_capacity(nt);
    let nmat = (mat_data.len() / FLOATS_PER_MAT).max(1);
    for t in 0..nt {
        let b = t * FLOATS_PER_TRI;
        let s = &tri_data[b..b + FLOATS_PER_TRI];
        let v0 = g3(s, 0);
        tris.push(Tri { v0, e1: g3(s, 3) - v0, e2: g3(s, 6) - v0 });
        shade.push(Shade {
            n0: g3(s, 9),
            n1: g3(s, 12),
            n2: g3(s, 15),
            mat: (s[18] as usize).min(nmat - 1) as u32,
        });
    }
    let (nodes, order) = build_bvh(&tris);
    let tris: Vec<Tri> = order.iter().map(|&i| tris[i as usize]).collect();
    let shade: Vec<Shade> = order.iter().map(|&i| shade[i as usize]).collect();

    let mut mats: Vec<Mat> = mat_data
        .chunks_exact(FLOATS_PER_MAT)
        .map(|m| Mat {
            col: v3(m[0], m[1], m[2]),
            rough: m[3].clamp(0.0, 1.0),
            metal: m[4].clamp(0.0, 1.0),
            emit: m[5].max(0.0),
        })
        .collect();
    if mats.is_empty() {
        mats.push(Mat { col: v3(0.8, 0.8, 0.8), rough: 0.5, metal: 0.0, emit: 0.0 });
    }

    let mut lights = Vec::new();
    let mut sun_disc = None;
    for l in light_data.chunks_exact(FLOATS_PER_LIGHT) {
        let sun = l[0] > 0.5;
        let pos = v3(l[1], l[2], l[3]);
        let col = v3(l[4], l[5], l[6]);
        let radius = l[7].max(0.0);
        if sun {
            let dir = pos.norm();
            let s = radius.max(0.004).sin();
            sun_disc = Some((dir, col / (s * s), radius.max(0.004).cos()));
            lights.push(Light { sun, pos: dir, col, radius });
        } else {
            lights.push(Light { sun, pos, col, radius });
        }
    }

    let eye = g3(cam, 0);
    let target = g3(cam, 3);
    let up_hint = g3(cam, 6);
    let fwd = (target - eye).norm();
    let mut right = fwd.cross(up_hint).norm();
    if right == V3::ZERO {
        right = v3(1.0, 0.0, 0.0);
    }
    let up = right.cross(fwd);
    let strength = env[9];
    let e = |i: usize| g3(env, i) * strength;
    Rt {
        w,
        h,
        tris,
        shade,
        nodes,
        mats,
        lights,
        eye,
        fwd,
        right,
        up,
        tan_half: (cam[9].to_radians() * 0.5).tan(),
        sky_top: e(0),
        sky_hor: e(3),
        sky_gnd: e(6),
        exposure: env[10].max(0.0),
        max_depth: (env[11] as u32).clamp(1, 12),
        sun_disc,
        accum: vec![0.0; w * h * 3],
        pixels: vec![255; w * h * 4],
    }
}

impl Rt {
    /// Adds one sample per pixel for rows y0..y1 and refreshes the 8-bit preview.
    pub fn render_rows(&mut self, y0: usize, y1: usize, sample: u32) {
        let aspect = self.w as f32 / self.h as f32;
        let y1 = y1.min(self.h);
        let inv_n = 1.0 / (sample as f32 + 1.0);
        for y in y0..y1 {
            for x in 0..self.w {
                let mut rng = Rng::new(x as u32, y as u32, sample);
                let jx = rng.f();
                let jy = rng.f();
                let u = ((x as f32 + jx) / self.w as f32 * 2.0 - 1.0) * aspect * self.tan_half;
                let v = (1.0 - (y as f32 + jy) / self.h as f32 * 2.0) * self.tan_half;
                let d = (self.fwd + self.right * u + self.up * v).norm();
                let mut c = self.trace(self.eye, d, &mut rng);
                // firefly clamp
                let m = c.max_comp();
                if m > 12.0 {
                    c = c * (12.0 / m);
                }
                let i = (y * self.w + x) * 3;
                self.accum[i] += c.x;
                self.accum[i + 1] += c.y;
                self.accum[i + 2] += c.z;
                let o = (y * self.w + x) * 4;
                self.pixels[o] = tonemap(self.accum[i] * inv_n * self.exposure);
                self.pixels[o + 1] = tonemap(self.accum[i + 1] * inv_n * self.exposure);
                self.pixels[o + 2] = tonemap(self.accum[i + 2] * inv_n * self.exposure);
                self.pixels[o + 3] = 255;
            }
        }
    }
}

#[allow(dead_code)]
const _: f32 = PI;
