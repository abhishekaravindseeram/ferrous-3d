import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/utils/cn";
import { core, initCore } from "@/engine/core";
import { defaultCamera } from "@/engine/camera";
import { evaluate, Store, type PrimKind } from "@/engine/scene";
import type { Shading } from "@/engine/gl";
import type { Tool } from "@/engine/transform";
import Viewport, { viewCommand, type Overlays } from "@/ui/Viewport";
import { Outliner, Properties, useStore } from "@/ui/Panels";
import RenderWindow from "@/ui/RenderWindow";
import { DropMenu, MenuList, type MenuItem } from "@/ui/widgets";

function download(name: string, data: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const TOOLS: { id: Tool; icon: string; label: string; hint: string }[] = [
  { id: "select", icon: "⬉", label: "Select", hint: "Click to select · Shift+click to extend" },
  { id: "move", icon: "✥", label: "Move", hint: "Move gizmo (or press G)" },
  { id: "rotate", icon: "↻", label: "Rotate", hint: "Rotate gizmo (or press R)" },
  { id: "scale", icon: "⤢", label: "Scale", hint: "Scale gizmo (or press S)" },
];

const SHORTCUTS: [string, string][] = [
  ["MMB drag · LMB drag on empty space", "Orbit"],
  ["Shift + drag", "Pan"],
  ["Wheel · Ctrl + drag", "Zoom"],
  ["Click · Shift+Click", "Select · extend selection"],
  ["G / R / S", "Grab · Rotate · Scale (modal)"],
  ["X / Y / Z (Shift = plane)", "Constrain transform to axis"],
  ["Type digits", "Numeric input while transforming"],
  ["Enter / LMB · Esc / RMB", "Confirm · Cancel transform"],
  ["Shift + A", "Add menu"],
  ["Shift + D", "Duplicate"],
  ["X · Delete", "Delete selected"],
  ["A · Alt + A", "Select all · Deselect all"],
  ["H · Alt + H", "Hide · Reveal"],
  ["Numpad 1 / 3 / 7 (Ctrl = opposite)", "Front · Right · Top view"],
  ["Numpad 5 · Numpad 0", "Perspective/Ortho · Reset view"],
  [". / Numpad . · Home", "Frame selected · Frame all"],
  ["Z", "Toggle wireframe"],
  ["Ctrl + Z · Ctrl + Shift + Z", "Undo · Redo"],
  ["F12", "Render image (Rust path tracer)"],
  ["Ctrl + S", "Save project"],
];

function StatusBar({ store }: { store: Store }) {
  useStore(store);
  const s = store.state;
  let verts = 0, faces = 0, tris = 0;
  for (const o of s.objects) {
    if (!o.visible || o.kind !== "mesh") continue;
    const ev = evaluate(o);
    if (ev) { verts += ev.verts; faces += ev.faces; tris += ev.tris; }
  }
  const c = core();
  return (
    <div className="flex h-6 shrink-0 items-center gap-4 bg-[#232323] px-3 text-[11px] text-neutral-400">
      <span>Objects <b className="text-neutral-200">{s.selection.length}/{s.objects.length}</b></span>
      <span>Verts <b className="text-neutral-200">{verts.toLocaleString()}</b></span>
      <span>Faces <b className="text-neutral-200">{faces.toLocaleString()}</b></span>
      <span>Tris <b className="text-neutral-200">{tris.toLocaleString()}</b></span>
      <span className="flex-1" />
      <span title="Size of the compiled Rust/WebAssembly engine">
        🦀 Rust core <b className="text-[#f0a35e]">{(c.wasmBytes / 1024).toFixed(0)} KB</b>
      </span>
      <span>WASM heap {(c.memoryBytes / 1048576).toFixed(1)} MB</span>
    </div>
  );
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const store = useMemo(() => new Store(), []);
  useStore(store); // keep menus (undo/redo availability) in sync
  const camera = useRef(defaultCamera()).current;
  const [tool, setTool] = useState<Tool>("move");
  const [shading, setShading] = useState<Shading>("material");
  const [overlays, setOverlays] = useState<Overlays>({ grid: true, wire: false });
  const [rendering, setRendering] = useState(false);
  const [addMenu, setAddMenu] = useState<{ x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<"help" | "about" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const probe = document.createElement("canvas");
    if (!probe.getContext("webgl2")) {
      setError("This browser does not support WebGL2, which the 3D viewport requires.");
      return;
    }
    initCore()
      .then(() => {
        store.loadDemo();
        setReady(true);
      })
      .catch((e) => setError(String(e)));
  }, [store]);

  // global shortcuts
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === "F12") { e.preventDefault(); setRendering(true); return; }
      if (e.key === "Escape") { setDialog(null); setAddMenu(null); }
      if (typing) return;
      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? store.redo() : store.undo(); }
      else if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); store.redo(); }
      else if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); download("scene.ferrous.json", store.serialize(), "application/json"); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [store]);

  useEffect(() => {
    if (!addMenu) return;
    const h = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest("[data-add-menu]")) setAddMenu(null);
    };
    window.addEventListener("pointerdown", h);
    return () => window.removeEventListener("pointerdown", h);
  }, [addMenu]);

  if (error)
    return (
      <div className="flex h-full items-center justify-center bg-[#1d1d1d] p-8 text-center text-neutral-300">
        <div><div className="mb-2 text-3xl">⚠️</div>{error}</div>
      </div>
    );
  if (!ready)
    return (
      <div className="flex h-full items-center justify-center bg-[#1d1d1d] text-neutral-400">
        <div className="text-center">
          <div className="mb-3 text-4xl">🦀</div>
          <div className="text-sm">Loading Rust core…</div>
        </div>
      </div>
    );

  const prim = (k: PrimKind) => () => store.addPrimitive(k);
  const addItems: MenuItem[] = [
    { label: "Cube", action: prim("cube") },
    { label: "Plane", action: prim("plane") },
    { label: "Grid", action: prim("grid") },
    { label: "UV Sphere", action: prim("sphere") },
    { label: "Ico Sphere", action: prim("ico") },
    { label: "Cylinder", action: prim("cylinder") },
    { label: "Cone", action: prim("cone") },
    { label: "Torus", action: prim("torus") },
    { sep: true },
    { label: "Point Light", action: () => store.addLight("point") },
    { label: "Sun Light", action: () => store.addLight("sun") },
  ];
  const v = (c: Parameters<typeof viewCommand>[2]) => () => viewCommand(store, camera, c);

  return (
    <div className="flex h-full flex-col bg-[#1d1d1d] text-neutral-200 select-none">
      {/* top bar */}
      <div className="flex h-8 shrink-0 items-center gap-1 bg-[#282828] px-2 shadow-md">
        <button onClick={() => setDialog("about")} className="mr-2 flex items-center gap-1.5 rounded px-1.5 text-[13px] font-bold tracking-tight hover:bg-white/10">
          <span className="text-[16px]">🦀</span>
          <span>Ferrous <span className="text-[#f0a35e]">3D</span></span>
        </button>
        <DropMenu
          label="File"
          items={[
            { label: "New", action: () => store.newScene() },
            { label: "Open…", action: () => fileInput.current?.click() },
            { label: "Save", hint: "Ctrl S", action: () => download("scene.ferrous.json", store.serialize(), "application/json") },
            { sep: true },
            { label: "Export Wavefront (.obj)", action: () => download("scene.obj", store.exportOBJ(), "text/plain") },
            { sep: true },
            { label: "Render Image", hint: "F12", action: () => setRendering(true) },
          ]}
        />
        <DropMenu
          label="Edit"
          items={[
            { label: "Undo", hint: "Ctrl Z", action: () => store.undo(), disabled: !store.canUndo },
            { label: "Redo", hint: "Ctrl Shift Z", action: () => store.redo(), disabled: !store.canRedo },
            { sep: true },
            { label: "Duplicate", hint: "Shift D", action: () => store.duplicateSelected() },
            { label: "Delete", hint: "X", action: () => store.deleteSelected() },
            { sep: true },
            { label: "Select All", hint: "A", action: () => store.selectAll(true) },
            { label: "Deselect All", hint: "Alt A", action: () => store.selectAll(false) },
            { label: "Hide Selected", hint: "H", action: () => store.hideSelected() },
            { label: "Reveal Hidden", hint: "Alt H", action: () => store.showAll() },
          ]}
        />
        <DropMenu label="Add" items={addItems} />
        <DropMenu
          label="View"
          items={[
            { label: "Front", hint: "Num 1", action: v("front") },
            { label: "Right", hint: "Num 3", action: v("right") },
            { label: "Top", hint: "Num 7", action: v("top") },
            { label: "Back", hint: "Ctrl Num 1", action: v("back") },
            { label: "Left", action: v("left") },
            { label: "Bottom", action: v("bottom") },
            { sep: true },
            { label: "Perspective / Orthographic", hint: "Num 5", action: v("persp") },
            { label: "Frame Selected", hint: ".", action: v("frameSel") },
            { label: "Frame All", hint: "Home", action: v("frameAll") },
            { label: "Reset View", hint: "Num 0", action: v("reset") },
            { sep: true },
            { label: "Wireframe", checked: shading === "wire", action: () => setShading("wire") },
            { label: "Solid", checked: shading === "solid", action: () => setShading("solid") },
            { label: "Material Preview", checked: shading === "material", action: () => setShading("material") },
          ]}
        />
        <DropMenu
          label="Help"
          items={[
            { label: "Keyboard Shortcuts", action: () => setDialog("help") },
            { label: "About Ferrous 3D", action: () => setDialog("about") },
          ]}
        />
        <div className="flex-1" />
        <button
          onClick={() => setRendering(true)}
          className="mr-1 flex h-6 items-center gap-1.5 rounded bg-[#e87d0d] px-3 text-[12px] font-semibold text-white hover:bg-[#f48e22]"
        >
          📷 Render <span className="text-[10px] opacity-75">F12</span>
        </button>
        <button onClick={() => setDialog("about")} className="hidden h-6 items-center rounded bg-black/30 px-2 text-[11px] text-neutral-400 hover:text-neutral-200 md:flex">
          app &lt; 5 MB · core {(core().wasmBytes / 1024).toFixed(0)} KB
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            try { store.deserialize(await f.text()); } catch (err) { alert(String(err)); }
            e.target.value = "";
          }}
        />
      </div>

      {/* main */}
      <div className="flex min-h-0 flex-1">
        <div className="flex w-[38px] shrink-0 flex-col items-center gap-1 bg-[#282828] py-2">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              title={`${t.label} — ${t.hint}`}
              onClick={() => setTool(t.id)}
              className={cn(
                "flex h-8 w-8 items-center justify-center rounded text-[17px] text-neutral-300 hover:bg-white/10",
                tool === t.id && "bg-[#4772b3] text-white",
              )}
            >
              {t.icon}
            </button>
          ))}
          <div className="my-1 h-px w-6 bg-white/10" />
          <button title="Add object (Shift+A)" onClick={(e) => setAddMenu({ x: e.clientX + 14, y: e.clientY - 10 })} className="flex h-8 w-8 items-center justify-center rounded text-[19px] text-neutral-300 hover:bg-white/10">＋</button>
          <button title="Duplicate (Shift+D)" onClick={() => store.duplicateSelected()} className="flex h-8 w-8 items-center justify-center rounded text-[15px] text-neutral-300 hover:bg-white/10">⧉</button>
          <button title="Delete (X)" onClick={() => store.deleteSelected()} className="flex h-8 w-8 items-center justify-center rounded text-[15px] text-neutral-300 hover:bg-red-500/30">🗑</button>
        </div>

        <div className="min-w-0 flex-1">
          <Viewport
            store={store}
            camera={camera}
            tool={tool}
            shading={shading}
            setShading={setShading}
            overlays={overlays}
            setOverlays={setOverlays}
            onAddMenu={(x, y) => setAddMenu({ x, y })}
          />
        </div>

        <div className="flex w-[290px] shrink-0 flex-col border-l border-black/60">
          <div className="h-[210px] shrink-0 border-b border-black/60">
            <Outliner store={store} />
          </div>
          <div className="min-h-0 flex-1">
            <Properties store={store} onRender={() => setRendering(true)} />
          </div>
        </div>
      </div>

      <StatusBar store={store} />

      {addMenu && (
        <div data-add-menu className="fixed z-[90]" style={{ left: Math.min(addMenu.x, window.innerWidth - 230), top: Math.min(addMenu.y, window.innerHeight - 340) }}>
          <div className="mb-1 rounded bg-[#232323] px-3 py-1 text-[11px] font-semibold text-neutral-400 ring-1 ring-black/70">Add</div>
          <MenuList items={addItems} onClose={() => setAddMenu(null)} />
        </div>
      )}

      {rendering && <RenderWindow store={store} camera={camera} onClose={() => setRendering(false)} />}

      {dialog && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/60 p-6" onPointerDown={() => setDialog(null)}>
          <div className="max-h-full w-[560px] max-w-full overflow-auto rounded-lg bg-[#2b2b2b] p-5 text-[12px] shadow-2xl ring-1 ring-black" onPointerDown={(e) => e.stopPropagation()}>
            {dialog === "help" ? (
              <>
                <h2 className="mb-3 text-[15px] font-bold">Keyboard shortcuts</h2>
                <table className="w-full">
                  <tbody>
                    {SHORTCUTS.map(([k, d]) => (
                      <tr key={k} className="border-b border-white/5">
                        <td className="py-1 pr-4 font-mono text-[11px] text-[#f0a35e]">{k}</td>
                        <td className="py-1 text-neutral-300">{d}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            ) : (
              <About />
            )}
            <div className="mt-4 text-right">
              <button className="h-7 rounded bg-[#545454] px-4 hover:bg-[#656565]" onClick={() => setDialog(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function About() {
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const pageBytes = nav?.decodedBodySize || document.documentElement.outerHTML.length;
  const wasm = core().wasmBytes;
  const rows: [string, string, string][] = [
    ["Blender 4.x (desktop install)", "≈ 950 MB", "bg-neutral-500"],
    ["Ferrous 3D — whole app (single HTML file)", `${(pageBytes / 1048576).toFixed(2)} MB`, "bg-[#e87d0d]"],
    ["   of which Rust/WASM engine", `${(wasm / 1024).toFixed(0)} KB`, "bg-[#f0a35e]"],
  ];
  return (
    <>
      <h2 className="mb-1 flex items-center gap-2 text-[16px] font-bold">🦀 Ferrous 3D</h2>
      <p className="mb-3 text-neutral-400">
        A tiny Blender-style 3D suite. The geometry engine, modifiers (Catmull-Clark subdivision, mirror, array, noise displace, twist,
        smooth), ray picking and the BVH path tracer are written in <b className="text-neutral-200">Rust</b> and compiled to
        WebAssembly with zero dependencies. The UI is React + WebGL2.
      </p>
      <div className="mb-3 space-y-1.5">
        {rows.map(([n, s, c], i) => (
          <div key={n}>
            <div className="mb-0.5 flex justify-between text-[11px]"><span className="whitespace-pre">{n}</span><b>{s}</b></div>
            <div className="h-2 overflow-hidden rounded-full bg-black/40">
              <div className={cn("h-full", c)} style={{ width: i === 0 ? "100%" : `${Math.max(0.6, (i === 1 ? pageBytes : wasm) / (950 * 1048576) * 100)}%` }} />
            </div>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-neutral-500">
        Rust source lives in <code>/rust-core</code>. Build natively with <code>cargo build --release</code> or for the web with the
        <code> wasm32-unknown-unknown</code> target.
      </p>
    </>
  );
}
