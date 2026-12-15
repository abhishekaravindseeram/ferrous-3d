import { useEffect, useRef, useState } from "react";
import type { Camera } from "@/engine/camera";
import { buildRtScene, RenderJob } from "@/engine/pathtrace";
import type { Store } from "@/engine/scene";
import { Btn } from "./widgets";

/** Modal "Render Image" window driven by the Rust path tracer. */
export default function RenderWindow({ store, camera, onClose }: { store: Store; camera: Camera; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const job = useRef<RenderJob | null>(null);
  const [info, setInfo] = useState({ progress: 0, sample: 0, samples: 0, elapsed: 0, tris: 0, done: false });
  const [run, setRun] = useState(0);

  useEffect(() => {
    const { width, height, samples } = store.state.render;
    const scene = buildRtScene(store.state, camera, width / height);
    const j = new RenderJob(scene, width, height, samples);
    job.current = j;
    const cv = canvas.current!;
    cv.width = width;
    cv.height = height;
    const ctx = cv.getContext("2d")!;
    let raf = 0;
    let lastUi = 0;
    const tick = () => {
      if (!j.done) j.step(20);
      const px = j.pixels();
      ctx.putImageData(new ImageData(px as unknown as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
      const now = performance.now();
      if (now - lastUi > 120 || j.done) {
        lastUi = now;
        setInfo({ progress: j.progress, sample: j.sample, samples, elapsed: j.elapsed, tris: j.triCount, done: j.done });
      }
      if (!j.done) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      j.dispose();
    };
  }, [store, camera, run]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  const save = () => {
    canvas.current!.toBlob((b) => {
      if (!b) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(b);
      a.download = "render.png";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }, "image/png");
  };

  const { width, height } = store.state.render;
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm">
      <div className="flex max-h-full max-w-full flex-col overflow-hidden rounded-lg bg-[#2b2b2b] shadow-2xl ring-1 ring-black">
        <div className="flex h-9 items-center gap-2 bg-[#383838] px-3 text-[12px]">
          <span className="font-semibold">📷 Render</span>
          <span className="text-neutral-400">
            {width}×{height} · {info.tris.toLocaleString()} triangles · Rust path tracer (BVH + NEE)
          </span>
          <div className="flex-1" />
          <Btn onClick={() => setRun((r) => r + 1)} title="Restart render">↻ Re-render</Btn>
          <Btn onClick={save}>💾 Save PNG</Btn>
          <Btn onClick={onClose}>✕ Close</Btn>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-[#1a1a1a] p-3">
          <canvas
            ref={canvas}
            className="mx-auto block rounded shadow-lg"
            style={{ maxWidth: "min(88vw, 1500px)", maxHeight: "68vh", width: "auto", height: "auto", aspectRatio: `${width}/${height}` }}
          />
        </div>
        <div className="flex h-8 items-center gap-3 bg-[#303030] px-3 text-[11px] text-neutral-300">
          <div className="h-2 w-56 overflow-hidden rounded-full bg-black/50">
            <div className="h-full bg-[#e87d0d] transition-all" style={{ width: `${info.progress * 100}%` }} />
          </div>
          <span className="tabular-nums">
            Sample {Math.min(info.sample + (info.done ? 0 : 1), info.samples)}/{info.samples}
          </span>
          <span className="tabular-nums text-neutral-500">{(info.elapsed / 1000).toFixed(1)} s</span>
          <span className="ml-auto text-neutral-500">{info.done ? "Finished" : "Rendering…"} · Esc to close</span>
        </div>
      </div>
    </div>
  );
}
