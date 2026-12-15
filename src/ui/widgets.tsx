import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/utils/cn";
import { fromHex, toHex } from "@/engine/scene";
import type { Vec3 } from "@/engine/math";

/** Blender-style number field: drag horizontally to scrub, click to type. */
export function NumField(props: {
  label?: string;
  value: number;
  onChange: (v: number) => void;
  onBegin?: () => void;
  step?: number; // value change per pixel
  min?: number;
  max?: number;
  precision?: number;
  suffix?: string;
  className?: string;
}) {
  const { label, value, onChange, onBegin, step = 0.01, min = -Infinity, max = Infinity, precision = 3, suffix = "" } = props;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const drag = useRef<{ x: number; v: number; moved: boolean } | null>(null);
  const clampV = (v: number) => Math.min(max, Math.max(min, v));

  const commit = () => {
    const v = parseFloat(text);
    setEditing(false);
    if (Number.isFinite(v) && v !== value) {
      onBegin?.();
      onChange(clampV(v));
    }
  };

  return (
    <div
      className={cn(
        "relative flex h-[22px] min-w-0 flex-1 cursor-ew-resize select-none items-center rounded-[4px] bg-[#545454] text-[11px] text-neutral-100 hover:bg-[#606060]",
        editing && "bg-[#1d1d1d] ring-1 ring-[#4772b3]",
        props.className,
      )}
      onPointerDown={(e) => {
        if (editing) return;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, v: value, moved: false };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const dx = e.clientX - d.x;
        if (!d.moved && Math.abs(dx) < 3) return;
        if (!d.moved) onBegin?.();
        d.moved = true;
        const nv = clampV(d.v + dx * step * (e.shiftKey ? 0.1 : 1) * (e.ctrlKey ? 10 : 1));
        onChange(Number(nv.toFixed(6)));
      }}
      onPointerUp={() => {
        const d = drag.current;
        drag.current = null;
        if (d && !d.moved) {
          setText(String(Number(value.toFixed(precision))));
          setEditing(true);
        }
      }}
    >
      {editing ? (
        <input
          autoFocus
          className="h-full w-full bg-transparent px-2 text-center outline-none"
          value={text}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") commit();
            if (e.key === "Escape") setEditing(false);
          }}
        />
      ) : (
        <>
          {label && <span className="pointer-events-none pl-2 text-neutral-300">{label}</span>}
          <span className="pointer-events-none flex-1 pr-2 text-center tabular-nums">
            {Number(value.toFixed(precision))}
            {suffix}
          </span>
        </>
      )}
    </div>
  );
}

export function Vec3Field(props: {
  value: Vec3;
  onChange: (v: Vec3) => void;
  onBegin?: () => void;
  step?: number;
  suffix?: string;
  precision?: number;
}) {
  return (
    <div className="flex flex-1 flex-col gap-px">
      {(["X", "Y", "Z"] as const).map((a, i) => (
        <NumField
          key={a}
          label={a}
          value={props.value[i]}
          step={props.step}
          suffix={props.suffix}
          precision={props.precision}
          onBegin={props.onBegin}
          onChange={(v) => {
            const n: Vec3 = [...props.value];
            n[i] = v;
            props.onChange(n);
          }}
        />
      ))}
    </div>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span className="w-[74px] shrink-0 pt-[3px] text-right text-[11px] text-neutral-400">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1">{children}</div>
    </div>
  );
}

export function ColorField({ value, onChange, onBegin }: { value: Vec3; onChange: (c: Vec3) => void; onBegin?: () => void }) {
  const started = useRef(false);
  return (
    <label className="relative h-[22px] flex-1 cursor-pointer overflow-hidden rounded-[4px] ring-1 ring-black/40" style={{ background: toHex(value) }}>
      <input
        type="color"
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        value={toHex(value)}
        onPointerDown={() => (started.current = false)}
        onChange={(e) => {
          if (!started.current) {
            onBegin?.();
            started.current = true;
          }
          onChange(fromHex(e.target.value));
        }}
      />
    </label>
  );
}

export function Panel({ title, children, open = true }: { title: string; children: ReactNode; open?: boolean }) {
  const [o, setO] = useState(open);
  return (
    <section className="border-b border-black/40">
      <button
        className="flex h-[22px] w-full items-center gap-1 bg-[#3d3d3d] px-2 text-left text-[11px] font-semibold text-neutral-200 hover:bg-[#444]"
        onClick={() => setO(!o)}
      >
        <span className="w-3 text-[9px] text-neutral-400">{o ? "▼" : "▶"}</span>
        {title}
      </button>
      {o && <div className="flex flex-col gap-1 bg-[#303030] p-2">{children}</div>}
    </section>
  );
}

export function Btn(props: {
  children: ReactNode;
  onClick?: () => void;
  active?: boolean;
  title?: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      title={props.title}
      disabled={props.disabled}
      onClick={props.onClick}
      className={cn(
        "flex h-[22px] items-center justify-center gap-1 rounded-[4px] px-2 text-[11px] text-neutral-100 transition-colors",
        props.active ? "bg-[#4772b3] hover:bg-[#5280c4]" : "bg-[#545454] hover:bg-[#656565]",
        props.disabled && "pointer-events-none opacity-40",
        props.className,
      )}
    >
      {props.children}
    </button>
  );
}

export interface MenuItem {
  label?: string;
  hint?: string;
  action?: () => void;
  disabled?: boolean;
  sep?: boolean;
  checked?: boolean;
}

export function MenuList({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  return (
    <div className="min-w-[210px] rounded-md bg-[#232323]/98 py-1 text-[12px] text-neutral-200 shadow-2xl ring-1 ring-black/70 backdrop-blur">
      {items.map((it, i) =>
        it.sep ? (
          <div key={i} className="my-1 border-t border-white/10" />
        ) : (
          <button
            key={i}
            disabled={it.disabled}
            className="flex w-full items-center justify-between gap-6 px-3 py-[3px] text-left hover:bg-[#4772b3] disabled:opacity-35 disabled:hover:bg-transparent"
            onClick={() => {
              onClose();
              it.action?.();
            }}
          >
            <span>
              <span className="inline-block w-4 text-[10px]">{it.checked ? "✓" : ""}</span>
              {it.label}
            </span>
            {it.hint && <span className="text-[10.5px] text-neutral-400">{it.hint}</span>}
          </button>
        ),
      )}
    </div>
  );
}

export function DropMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", h);
    return () => window.removeEventListener("pointerdown", h);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        className={cn("h-6 rounded px-2.5 text-[12px] text-neutral-200 hover:bg-white/10", open && "bg-white/15")}
        onClick={() => setOpen(!open)}
      >
        {label}
      </button>
      {open && (
        <div className="absolute left-0 top-7 z-50">
          <MenuList items={items} onClose={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}
