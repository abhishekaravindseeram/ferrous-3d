//! Ferrous core: C-ABI surface exported to JavaScript through WebAssembly.
//!
//! Conventions
//! * JS allocates scratch memory with `alloc` / `dealloc` and passes pointers.
//! * Functions that produce data write into global output buffers which JS
//!   reads through the `out_*_ptr` / `out_*_len` accessors (and copies right away).
#![allow(static_mut_refs)]
#![allow(clippy::missing_safety_doc)]

mod math;
mod mesh;
mod rt;

use math::*;
use mesh::*;
use std::slice::from_raw_parts as slice;

struct Out {
    p: Vec<f32>,
    sizes: Vec<u32>,
    idx: Vec<u32>,
    f: Vec<f32>,
    w: Vec<f32>,
}
static mut OUT: Out = Out { p: Vec::new(), sizes: Vec::new(), idx: Vec::new(), f: Vec::new(), w: Vec::new() };
static mut RT: Option<rt::Rt> = None;

fn emit(m: Mesh) {
    unsafe {
        OUT.p.clear();
        OUT.p.reserve(m.p.len() * 3);
        for q in &m.p {
            OUT.p.extend_from_slice(&[q.x, q.y, q.z]);
        }
        OUT.sizes = m.sizes;
        OUT.idx = m.idx;
    }
}

unsafe fn read_mesh(pp: *const f32, nv: u32, sp: *const u32, nf: u32, ip: *const u32, ni: u32) -> Mesh {
    let pf = slice(pp, nv as usize * 3);
    Mesh {
        p: (0..nv as usize).map(|i| v3(pf[i * 3], pf[i * 3 + 1], pf[i * 3 + 2])).collect(),
        sizes: slice(sp, nf as usize).to_vec(),
        idx: slice(ip, ni as usize).to_vec(),
    }
}

// ---------------------------------------------------------------- memory
#[no_mangle]
pub extern "C" fn alloc(bytes: usize) -> *mut u8 {
    let mut v: Vec<u64> = Vec::with_capacity(bytes.div_ceil(8).max(1));
    let p = v.as_mut_ptr() as *mut u8;
    std::mem::forget(v);
    p
}

#[no_mangle]
pub unsafe extern "C" fn dealloc(p: *mut u8, bytes: usize) {
    drop(Vec::from_raw_parts(p as *mut u64, 0, bytes.div_ceil(8).max(1)));
}

#[no_mangle]
pub extern "C" fn version() -> u32 {
    100
}

macro_rules! out_accessors {
    ($($ptr:ident, $len:ident, $field:ident);*) => {$(
        #[no_mangle] pub extern "C" fn $ptr() -> *const u8 { unsafe { OUT.$field.as_ptr() as *const u8 } }
        #[no_mangle] pub extern "C" fn $len() -> u32 { unsafe { OUT.$field.len() as u32 } }
    )*};
}
out_accessors!(
    out_p_ptr, out_p_len, p;
    out_s_ptr, out_s_len, sizes;
    out_i_ptr, out_i_len, idx;
    out_f_ptr, out_f_len, f;
    out_w_ptr, out_w_len, w
);

// ---------------------------------------------------------------- primitives
#[no_mangle]
pub extern "C" fn prim_cube(size: f32) {
    emit(cube(size));
}
#[no_mangle]
pub extern "C" fn prim_plane(size: f32) {
    emit(grid(1, size));
}
#[no_mangle]
pub extern "C" fn prim_grid(n: u32, size: f32) {
    emit(grid(n, size));
}
#[no_mangle]
pub extern "C" fn prim_sphere(segs: u32, rings: u32, r: f32) {
    emit(uv_sphere(segs, rings, r));
}
#[no_mangle]
pub extern "C" fn prim_ico(sub: u32, r: f32) {
    emit(ico_sphere(sub, r));
}
#[no_mangle]
pub extern "C" fn prim_cone(n: u32, r1: f32, r2: f32, depth: f32) {
    emit(cone(n, r1, r2, depth));
}
#[no_mangle]
pub extern "C" fn prim_torus(maj: u32, min: u32, big_r: f32, small_r: f32) {
    emit(torus(maj, min, big_r, small_r));
}

// ---------------------------------------------------------------- modifiers
macro_rules! mesh_fn {
    ($name:ident ( $($arg:ident : $ty:ty),* ) |$m:ident| $body:block) => {
        #[no_mangle]
        pub unsafe extern "C" fn $name(
            pp: *const f32, nv: u32, sp: *const u32, nf: u32, ip: *const u32, ni: u32,
            $($arg: $ty),*
        ) -> u32 {
            let $m = read_mesh(pp, nv, sp, nf, ip, ni);
            if !$m.is_valid() { return 0; }
            let result: Mesh = $body;
            emit(result);
            1
        }
    };
}

mesh_fn!(mod_subsurf(levels: u32) |m| { subdivide(&m, levels) });
mesh_fn!(mod_mirror(axis: u32, merge: f32) |m| { mirror(&m, axis.min(2) as usize, merge) });
mesh_fn!(mod_array(count: u32, rx: f32, ry: f32, rz: f32) |m| { array(&m, count, v3(rx, ry, rz)) });
mesh_fn!(mod_displace(strength: f32, scale: f32, offset: f32) |m| {
    let mut m = m; displace(&mut m, strength, scale, offset); m
});
mesh_fn!(mod_twist(axis: u32, angle: f32) |m| {
    let mut m = m; twist(&mut m, axis.min(2) as usize, angle); m
});
mesh_fn!(mod_smooth(iters: u32, factor: f32) |m| {
    let mut m = m; smooth(&mut m, iters, factor); m
});

/// Builds shaded triangle buffer (out_f) and edge buffer (out_w).
#[no_mangle]
pub unsafe extern "C" fn build_buffers(
    pp: *const f32,
    nv: u32,
    sp: *const u32,
    nf: u32,
    ip: *const u32,
    ni: u32,
    smooth: u32,
    cos_thr: f32,
) -> u32 {
    let m = read_mesh(pp, nv, sp, nf, ip, ni);
    if !m.is_valid() {
        OUT.f.clear();
        OUT.w.clear();
        return 0;
    }
    OUT.f = render_buf(&m, smooth != 0, cos_thr);
    OUT.w = wire_buf(&m);
    1
}

#[no_mangle]
pub unsafe extern "C" fn ray_mesh(buf: *const f32, floats: u32, ox: f32, oy: f32, oz: f32, dx: f32, dy: f32, dz: f32) -> f32 {
    raycast(slice(buf, floats as usize), v3(ox, oy, oz), v3(dx, dy, dz))
}

// ---------------------------------------------------------------- path tracer
#[no_mangle]
pub unsafe extern "C" fn rt_setup(
    tris: *const f32,
    tri_floats: u32,
    mats: *const f32,
    mat_floats: u32,
    lights: *const f32,
    light_floats: u32,
    cam: *const f32,
    env: *const f32,
    w: u32,
    h: u32,
) {
    RT = Some(rt::setup(
        slice(tris, tri_floats as usize),
        slice(mats, mat_floats as usize),
        slice(lights, light_floats as usize),
        slice(cam, 10),
        slice(env, 12),
        w.clamp(1, 4096) as usize,
        h.clamp(1, 4096) as usize,
    ));
}

#[no_mangle]
pub unsafe extern "C" fn rt_rows(y0: u32, y1: u32, sample: u32) {
    if let Some(r) = RT.as_mut() {
        r.render_rows(y0 as usize, y1 as usize, sample);
    }
}

#[no_mangle]
pub unsafe extern "C" fn rt_pixels_ptr() -> *const u8 {
    RT.as_ref().map_or(core::ptr::null(), |r| r.pixels.as_ptr())
}

#[no_mangle]
pub unsafe extern "C" fn rt_pixels_len() -> u32 {
    RT.as_ref().map_or(0, |r| r.pixels.len() as u32)
}

#[no_mangle]
pub unsafe extern "C" fn rt_free() {
    RT = None;
}
