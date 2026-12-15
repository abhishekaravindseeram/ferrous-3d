import { useState, useSyncExternalStore } from "react";
import { cn } from "@/utils/cn";
import { MOD_DEFS, type ModType, type SceneObject, type Store } from "@/engine/scene";
import { evaluate } from "@/engine/scene";
import { Btn, ColorField, NumField, Panel, Row, Vec3Field } from "./widgets";

export function useStore(store: Store) {
  useSyncExternalStore(store.subscribe, store.getVersion);
}

// ------------------------------------------------------------------ Outliner
export function Outliner({ store }: { store: Store }) {
  useStore(store);
  const [renaming, setRenaming] = useState<number | null>(null);
  const st = store.state;
  return (
    <div className="flex h-full min-h-0 flex-col bg-[#2b2b2b]">
      <div className="flex h-6 shrink-0 items-center justify-between bg-[#303030] px-2 text-[11px] font-semibold text-neutral-300">
        <span>Outliner</span>
        <span className="font-normal text-neutral-500">{st.objects.length} objects</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-0.5 text-[12px]">
        <div className="flex items-center gap-1 px-2 py-[2px] text-neutral-400">
          <span className="text-[9px]">▼</span> <span>▣ Scene Collection</span>
        </div>
        {st.objects.map((o) => {
          const sel = st.selection.includes(o.id);
          return (
            <div
              key={o.id}
              onClick={(e) => store.select(o.id, e.shiftKey || e.ctrlKey || e.metaKey)}
              onDoubleClick={() => setRenaming(o.id)}
              className={cn(
                "group flex h-[22px] cursor-default items-center gap-1.5 pl-6 pr-1.5",
                sel ? (st.active === o.id ? "bg-[#4772b3]" : "bg-[#334a6e]") : "hover:bg-white/5",
                !o.visible && "opacity-50",
              )}
            >
              <span className={cn("w-4 text-center text-[12px]", o.kind === "light" ? "text-yellow-300" : "text-[#e8914a]")}>
                {o.kind === "light" ? (o.light?.kind === "sun" ? "☀" : "💡") : "▲"}
              </span>
              {renaming === o.id ? (
                <input
                  autoFocus
                  defaultValue={o.name}
                  className="min-w-0 flex-1 rounded bg-black/60 px-1 text-[12px] outline-none"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") setRenaming(null);
                  }}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v && v !== o.name) store.edit(() => (o.name = v));
                    setRenaming(null);
                  }}
                />
              ) : (
                <span className="min-w-0 flex-1 truncate">{o.name}</span>
              )}
              <button
                title="Toggle visibility"
                className="w-5 text-center text-[12px] text-neutral-300 opacity-70 hover:opacity-100"
                onClick={(e) => {
                  e.stopPropagation();
                  store.edit(() => (o.visible = !o.visible));
                }}
              >
                {o.visible ? "👁" : "⊘"}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Properties
type Tab = "object" | "material" | "modifiers" | "world" | "render";

const RES_PRESETS: [string, number, number][] = [
  ["480 × 270", 480, 270],
  ["640 × 360", 640, 360],
  ["960 × 540", 960, 540],
  ["1280 × 720", 1280, 720],
  ["1920 × 1080", 1920, 1080],
];

export function Properties({ store, onRender }: { store: Store; onRender: () => void }) {
  useStore(store);
  const [tab, setTab] = useState<Tab>("object");
  const o = store.activeObject;
  const isLight = o?.kind === "light";
  const tabs: [Tab, string, string][] = [
    ["object", "▣", "Object"],
    ["material", isLight ? "☀" : "◉", isLight ? "Light" : "Material"],
    ["modifiers", "🔧", "Modifiers"],
    ["world", "◍", "World"],
    ["render", "📷", "Render"],
  ];
  const needsObj = (tab === "object" || tab === "material" || tab === "modifiers") && !o;
  return (
    <div className="flex h-full min-h-0 bg-[#2b2b2b]">
      <div className="flex w-8 shrink-0 flex-col gap-0.5 bg-[#252525] py-1">
        {tabs.map(([id, icon, title]) => (
          <button
            key={id}
            title={title}
            onClick={() => setTab(id)}
            className={cn(
              "mx-0.5 flex h-7 items-center justify-center rounded text-[14px] text-neutral-300 hover:bg-white/10",
              tab === id && "bg-[#4772b3] text-white",
            )}
          >
            {icon}
          </button>
        ))}
      </div>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-10 flex h-6 items-center bg-[#303030] px-2 text-[11px] font-semibold text-neutral-300">
          {tabs.find((t) => t[0] === tab)?.[2]}
          {o && (tab === "object" || tab === "material" || tab === "modifiers") && (
            <span className="ml-2 truncate font-normal text-neutral-500">· {o.name}</span>
          )}
        </div>
        {needsObj && <p className="p-4 text-center text-[11px] text-neutral-500">Select an object in the viewport or outliner.</p>}
        {tab === "object" && o && <ObjectTab store={store} o={o} />}
        {tab === "material" && o && (isLight ? <LightTab store={store} o={o} /> : <MaterialTab store={store} o={o} />)}
        {tab === "modifiers" && o && <ModifiersTab store={store} o={o} />}
        {tab === "world" && <WorldTab store={store} />}
        {tab === "render" && <RenderTab store={store} onRender={onRender} />}
      </div>
    </div>
  );
}

function ObjectTab({ store, o }: { store: Store; o: SceneObject }) {
  const begin = () => store.checkpoint();
  const set = (fn: () => void) => store.edit(fn, false);
  const ev = o.kind === "mesh" ? evaluate(o) : null;
  return (
    <>
      <Panel title="Transform">
        <Row label="Name">
          <input
            key={o.id + o.name}
            defaultValue={o.name}
            className="h-[22px] min-w-0 flex-1 rounded-[4px] bg-[#1d1d1d] px-2 text-[11px] outline-none ring-1 ring-transparent focus:ring-[#4772b3]"
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v && v !== o.name) store.edit(() => (o.name = v));
            }}
          />
        </Row>
        <Row label="Location">
          <Vec3Field value={o.loc} step={0.02} suffix=" m" onBegin={begin} onChange={(v) => set(() => (o.loc = v))} />
        </Row>
        <Row label="Rotation">
          <Vec3Field value={o.rot} step={0.5} suffix="°" precision={2} onBegin={begin} onChange={(v) => set(() => (o.rot = v))} />
        </Row>
        {o.kind === "mesh" && (
          <Row label="Scale">
            <Vec3Field value={o.scale} step={0.01} onBegin={begin} onChange={(v) => set(() => (o.scale = v))} />
          </Row>
        )}
      </Panel>
      {o.kind === "mesh" && (
        <Panel title="Shading">
          <Row label="">
            <Btn active={o.smooth} className="flex-1" onClick={() => store.edit(() => (o.smooth = true))}>Smooth</Btn>
            <Btn active={!o.smooth} className="flex-1" onClick={() => store.edit(() => (o.smooth = false))}>Flat</Btn>
          </Row>
          {o.smooth && (
            <Row label="Auto angle">
              <NumField value={o.smoothAngle} min={1} max={180} step={0.5} precision={0} suffix="°" onBegin={begin} onChange={(v) => set(() => (o.smoothAngle = v))} />
            </Row>
          )}
        </Panel>
      )}
      <Panel title="Visibility">
        <Row label="">
          <Btn active={o.visible} className="flex-1" onClick={() => store.edit(() => (o.visible = !o.visible))}>
            {o.visible ? "👁 Visible" : "⊘ Hidden"}
          </Btn>
        </Row>
      </Panel>
      {ev && (
        <Panel title="Mesh statistics" open={false}>
          <div className="grid grid-cols-3 gap-1 text-center text-[11px] text-neutral-300">
            {[["Verts", ev.verts], ["Faces", ev.faces], ["Tris", ev.tris]].map(([k, v]) => (
              <div key={k as string} className="rounded bg-black/25 py-1">
                <div className="text-[13px] tabular-nums text-white">{(v as number).toLocaleString()}</div>
                <div className="text-neutral-500">{k}</div>
              </div>
            ))}
          </div>
          <p className="text-[10px] text-neutral-500">Evaluated by the Rust core after modifiers.</p>
        </Panel>
      )}
    </>
  );
}

const PRESETS: [string, Partial<SceneObject["material"]>][] = [
  ["Matte", { roughness: 0.9, metallic: 0, emission: 0 }],
  ["Plastic", { roughness: 0.3, metallic: 0, emission: 0 }],
  ["Metal", { roughness: 0.2, metallic: 1, emission: 0 }],
  ["Glow", { roughness: 0.5, metallic: 0, emission: 4 }],
];

function MaterialTab({ store, o }: { store: Store; o: SceneObject }) {
  const m = o.material;
  const begin = () => store.checkpoint();
  const set = (fn: () => void) => store.edit(fn, false);
  return (
    <>
      <Panel title="Surface">
        <Row label="Base Color">
          <ColorField value={m.color} onBegin={begin} onChange={(c) => set(() => (m.color = c))} />
        </Row>
        <Row label="Metallic">
          <NumField value={m.metallic} min={0} max={1} step={0.004} precision={2} onBegin={begin} onChange={(v) => set(() => (m.metallic = v))} />
        </Row>
        <Row label="Roughness">
          <NumField value={m.roughness} min={0} max={1} step={0.004} precision={2} onBegin={begin} onChange={(v) => set(() => (m.roughness = v))} />
        </Row>
        <Row label="Emission">
          <NumField value={m.emission} min={0} max={100} step={0.02} precision={2} onBegin={begin} onChange={(v) => set(() => (m.emission = v))} />
        </Row>
      </Panel>
      <Panel title="Presets">
        <div className="grid grid-cols-4 gap-1">
          {PRESETS.map(([name, p]) => (
            <Btn key={name} onClick={() => store.edit(() => Object.assign(m, p))}>{name}</Btn>
          ))}
        </div>
        <p className="text-[10px] text-neutral-500">Shown in Material preview and in the Rust path tracer (F12).</p>
      </Panel>
    </>
  );
}

function LightTab({ store, o }: { store: Store; o: SceneObject }) {
  const l = o.light!;
  const begin = () => store.checkpoint();
  const set = (fn: () => void) => store.edit(fn, false);
  const sun = l.kind === "sun";
  return (
    <Panel title={sun ? "Sun" : "Point"}>
      <Row label="Color">
        <ColorField value={l.color} onBegin={begin} onChange={(c) => set(() => (l.color = c))} />
      </Row>
      <Row label={sun ? "Strength" : "Power"}>
        <NumField value={l.power} min={0} max={100000} step={sun ? 0.01 : 2} precision={sun ? 2 : 0} suffix={sun ? "" : " W"} onBegin={begin} onChange={(v) => set(() => (l.power = v))} />
      </Row>
      <Row label={sun ? "Angle" : "Radius"}>
        <NumField value={l.radius} min={0} max={sun ? 30 : 5} step={sun ? 0.05 : 0.005} precision={2} suffix={sun ? "°" : " m"} onBegin={begin} onChange={(v) => set(() => (l.radius = v))} />
      </Row>
      <p className="text-[10px] text-neutral-500">
        {sun ? "Rotate the sun (R) to change its direction. Larger angle = softer shadows." : "Larger radius = softer shadows."}
      </p>
    </Panel>
  );
}

function ModifiersTab({ store, o }: { store: Store; o: SceneObject }) {
  if (o.kind !== "mesh") return <p className="p-4 text-center text-[11px] text-neutral-500">Lights have no modifiers.</p>;
  return (
    <div className="flex flex-col gap-1 p-2">
      <div className="flex gap-1">
        <select
          className="h-[24px] flex-1"
          value=""
          onChange={(e) => e.target.value && store.addModifier(o, e.target.value as ModType)}
        >
          <option value="">＋ Add Modifier…</option>
          {(Object.keys(MOD_DEFS) as ModType[]).map((t) => (
            <option key={t} value={t}>{MOD_DEFS[t].label}</option>
          ))}
        </select>
        <Btn disabled={!o.modifiers.length} onClick={() => store.applyModifiers(o)} title="Bake all modifiers into the mesh">Apply all</Btn>
      </div>
      {o.modifiers.length === 0 && (
        <p className="p-3 text-center text-[11px] text-neutral-500">
          No modifiers. Try <b>Subdivision Surface</b> on the cube — it runs Catmull-Clark in Rust/WASM.
        </p>
      )}
      {o.modifiers.map((m, idx) => {
        const def = MOD_DEFS[m.type];
        return (
          <div key={m.id} className="overflow-hidden rounded-md border border-black/50 bg-[#303030]">
            <div className="flex h-[26px] items-center gap-1 bg-[#3a3a3a] px-1.5 text-[11px]">
              <input type="checkbox" checked={m.enabled} onChange={() => store.edit(() => (m.enabled = !m.enabled))} />
              <span className="text-neutral-400">{def.icon}</span>
              <span className="min-w-0 flex-1 truncate font-semibold">{def.label}</span>
              <button className="px-1 text-neutral-400 hover:text-white disabled:opacity-30" disabled={idx === 0} onClick={() => store.moveModifier(o, m.id, -1)}>▲</button>
              <button className="px-1 text-neutral-400 hover:text-white disabled:opacity-30" disabled={idx === o.modifiers.length - 1} onClick={() => store.moveModifier(o, m.id, 1)}>▼</button>
              <button className="px-1 text-neutral-400 hover:text-red-400" onClick={() => store.removeModifier(o, m.id)}>✕</button>
            </div>
            <div className="flex flex-col gap-1 p-2">
              {def.params.map((p) => (
                <Row key={p.key} label={p.label}>
                  {p.options ? (
                    <select className="h-[22px] flex-1" value={m.params[p.key]} onChange={(e) => store.edit(() => (m.params[p.key] = +e.target.value))}>
                      {p.options.map((n, i) => <option key={n} value={i}>{n}</option>)}
                    </select>
                  ) : (
                    <NumField
                      value={m.params[p.key]}
                      min={p.min}
                      max={p.max}
                      step={p.step}
                      precision={p.int ? 0 : 3}
                      onBegin={() => store.checkpoint()}
                      onChange={(v) => store.edit(() => (m.params[p.key] = p.int ? Math.round(v) : v), false)}
                    />
                  )}
                </Row>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function WorldTab({ store }: { store: Store }) {
  const w = store.state.world;
  const begin = () => store.checkpoint();
  const set = (fn: () => void) => store.edit(fn, false);
  return (
    <Panel title="Sky (Rendered view)">
      <Row label="Zenith"><ColorField value={w.top} onBegin={begin} onChange={(c) => set(() => (w.top = c))} /></Row>
      <Row label="Horizon"><ColorField value={w.horizon} onBegin={begin} onChange={(c) => set(() => (w.horizon = c))} /></Row>
      <Row label="Ground"><ColorField value={w.ground} onBegin={begin} onChange={(c) => set(() => (w.ground = c))} /></Row>
      <Row label="Strength">
        <NumField value={w.strength} min={0} max={20} step={0.01} precision={2} onBegin={begin} onChange={(v) => set(() => (w.strength = v))} />
      </Row>
    </Panel>
  );
}

function RenderTab({ store, onRender }: { store: Store; onRender: () => void }) {
  const r = store.state.render;
  const begin = () => store.checkpoint();
  const set = (fn: () => void) => store.edit(fn, false);
  const cur = RES_PRESETS.findIndex((p) => p[1] === r.width && p[2] === r.height);
  return (
    <>
      <Panel title="Path Tracer (Rust → WASM)">
        <Row label="Resolution">
          <select
            className="h-[22px] flex-1"
            value={cur}
            onChange={(e) => {
              const p = RES_PRESETS[+e.target.value];
              if (p) store.edit(() => { r.width = p[1]; r.height = p[2]; });
            }}
          >
            {cur < 0 && <option value={-1}>{r.width} × {r.height}</option>}
            {RES_PRESETS.map((p, i) => <option key={p[0]} value={i}>{p[0]}</option>)}
          </select>
        </Row>
        <Row label="Samples">
          <NumField value={r.samples} min={1} max={2048} step={0.5} precision={0} onBegin={begin} onChange={(v) => set(() => (r.samples = Math.round(v)))} />
        </Row>
        <Row label="Bounces">
          <NumField value={r.bounces} min={1} max={12} step={0.05} precision={0} onBegin={begin} onChange={(v) => set(() => (r.bounces = Math.round(v)))} />
        </Row>
        <Row label="Exposure">
          <NumField value={r.exposure} min={0.05} max={10} step={0.005} precision={2} onBegin={begin} onChange={(v) => set(() => (r.exposure = v))} />
        </Row>
        <Btn className="mt-1 h-7 bg-[#e87d0d] text-[12px] font-semibold hover:bg-[#f48e22]" onClick={onRender}>
          📷 Render Image <span className="ml-1 text-[10px] opacity-70">F12</span>
        </Btn>
      </Panel>
    </>
  );
}
