# 🦀 Ferrous 3D

**A tiny Blender-style 3D editor powered by Rust / WebAssembly — the whole app is one HTML file under 0.45 MB.**

### 🚀 Live demo: [ferrous-3d.vercel.app](https://ferrous-3d.vercel.app)

Open it in your browser. No install, no login.

## Why Ferrous 3D?

Blender is a great tool, but it is a ~950 MB desktop install. Ferrous 3D asks a simple question:

> How much of a Blender-style editor can you fit into a single web page?

| | Size |
|---|---|
| Blender (desktop install) | ≈ 950 MB |
| **Ferrous 3D — entire app, one `dist/index.html`** | **441.95 kB** (148.80 kB gzip) |
| …of which the Rust/WASM engine | ≈ 84–86 kB |

No Python, no bundled libraries, no textures, no Cycles/Eevee/OpenVDB/FFmpeg. The engine is
~2k lines of dependency-free Rust built with `opt-level="z"`, LTO, `panic="abort"` and `strip`.

## Features

### Rust core (`rust-core/`, zero dependencies → WebAssembly)

- Polygon mesh engine (n-gons) with primitives: cube, plane, grid, UV sphere, ico sphere,
  cylinder, cone, torus
- Modifiers: **Catmull-Clark subdivision surface**, mirror, array, noise displace, twist, smooth
- Smooth / flat / auto-smooth (angle-based) normal generation, wire-edge extraction
- Ray–mesh picking
- **Progressive path tracer** (`F12`): BVH, next-event estimation for sun + point lights,
  soft shadows, diffuse / metallic / fresnel-specular materials, emission, procedural sky,
  ACES tone-mapping

### Web front-end (React + Tailwind + hand-written WebGL2)

- Blender-style layout: menus, tool shelf, 3D viewport, outliner, properties editor
  (Object / Material / Modifiers / World / Render), status bar
- Viewport: orbit / pan / zoom, view gizmo, orthographic & perspective,
  Wireframe / Solid / Material-preview shading, depth-aware selection outline, adaptive grid
- Move / Rotate / Scale gizmos **and** Blender modal transforms: `G` `R` `S`,
  `X`/`Y`/`Z` axis lock (`Shift` = plane), numeric input
- Undo / redo, duplicate, hide, multi-select, drag-to-scrub number fields
- Save / open project (`.json`), export Wavefront `.obj`, save rendered PNG

## Keyboard shortcuts

| Key | Action |
|---|---|
| `G` | Move (grab) selected object |
| `R` | Rotate selected object |
| `S` | Scale selected object |
| `X` / `Y` / `Z` | Lock transform to an axis (`Shift` = lock to a plane) |
| `F12` | Render (progressive path tracer) |

Press **Help ▸ Keyboard Shortcuts** in the app for the full list.

## Tech stack

- **Rust** — geometry + path-tracing core, zero external crates, compiled to **WebAssembly**
- **React + TypeScript** — editor UI
- **Tailwind CSS** — styling
- **WebGL2** — hand-written viewport renderer (no three.js)
- **Vite** (+ `vite-plugin-singlefile`) — builds everything into one self-contained `dist/index.html`

## Project structure

```text
ferrous-3d/
├── rust-core/          # Rust engine (mesh, modifiers, path tracer)
│   ├── Cargo.toml
│   └── src/
│       ├── lib.rs      # WASM exports
│       ├── math.rs
│       ├── mesh.rs     # mesh engine + modifiers
│       └── rt.rs       # path tracer
├── src/
│   ├── App.tsx
│   ├── engine/         # WebGL2 renderer, camera, scene, transforms
│   │   └── core.wasm   # compiled Rust engine (included in repo)
│   └── ui/             # viewport, panels, widgets, render window
├── scripts/            # headless smoke tests (test-core.mjs, test-app.ts)
├── index.html
└── package.json
```

## Build & run

**Clone runs directly** — the compiled Rust engine (`src/engine/core.wasm`) is included
in this repo, so no Rust setup is needed to run the app. You only need Node.js.

```bash
git clone https://github.com/abhishekaravindseeram/ferrous-3d.git
cd ferrous-3d
npm install
npm run dev          # Vite dev server
```

Production build (single self-contained `dist/index.html`):

```bash
npm run build        # -> dist/index.html (441.95 kB)
```

### Optional: rebuild the Rust engine

Only needed if you change the Rust code in `rust-core/`. Requires
[Rust](https://rustup.rs/) with the WASM target.

```bash
# one-time: add the WebAssembly target
rustup target add wasm32-unknown-unknown

# build the Rust engine -> src/engine/core.wasm
cd rust-core
cargo test                                            # unit tests
cargo build --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/ferrous_core.wasm ../src/engine/core.wasm
cd ..
npm run build
```

`scripts/test-core.mjs` and `scripts/test-app.ts` are headless smoke tests — they path-trace
the scene in Node and write PNGs. See the comments at the top of each file.

## Author

**Abhishek Aravind Seeram** — BTech CSE (cybersecurity) student at GITAM University.
Focus: ethical hacking, red teaming, SOC analysis, and fast, lightweight software in Rust.

- GitHub: [@abhishekaravindseeram](https://github.com/abhishekaravindseeram)
- Live demo: [ferrous-3d.vercel.app](https://ferrous-3d.vercel.app)
