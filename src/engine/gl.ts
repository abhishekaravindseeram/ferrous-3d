import { evaluate, modelMatrix, objectKey, type SceneObject, type SceneState } from "./scene";
import type { View } from "./camera";
import { normalMatrix, type M4, type Vec3 } from "./math";

export type Shading = "wire" | "solid" | "material";

export interface DrawOpts {
  shading: Shading;
  grid: boolean;
  overlayWire: boolean;
  target: Vec3;
  dist: number;
  ortho: boolean;
}

const MESH_VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm;
uniform mat4 uVP; uniform mat4 uModel; uniform mat3 uNrm;
out vec3 vN; out vec3 vW;
void main(){ vec4 w = uModel*vec4(aPos,1.0); vW = w.xyz; vN = uNrm*aNrm; gl_Position = uVP*w; }`;

const MESH_FS = `#version 300 es
precision highp float;
in vec3 vN; in vec3 vW;
uniform vec3 uColor, uEye, uRight, uUp, uFwd, uFlat; uniform float uRough, uMetal; uniform int uMode;
out vec4 o;
void main(){
  if(uMode==3){ o = vec4(uFlat,1.0); return; }
  vec3 n = normalize(vN); vec3 v = normalize(uEye - vW);
  if(dot(n,v) < 0.0) n = -n;
  vec3 l1 = normalize(-uRight*0.55 + uUp*0.65 - uFwd*0.75);
  vec3 l2 = normalize( uRight*0.80 + uUp*0.10 - uFwd*0.50);
  vec3 l3 = normalize(-uUp*0.60 - uFwd*0.40);
  float d = 0.30 + 0.12*n.z + 0.62*max(dot(n,l1),0.0) + 0.28*max(dot(n,l2),0.0) + 0.10*max(dot(n,l3),0.0);
  vec3 h = normalize(l1+v);
  float sp = pow(max(dot(n,h),0.0), 40.0) * (1.0 - uRough*0.8) * 0.35;
  vec3 c = uColor * d;
  if(uMode==1){
    vec3 r = reflect(-v,n);
    vec3 env = mix(vec3(0.20,0.20,0.23), vec3(0.65,0.75,0.95), smoothstep(-0.3,0.6,r.z));
    float f = 0.04 + 0.96*pow(1.0 - max(dot(n,v),0.0), 5.0);
    float k = clamp(uMetal*(1.0-uRough*0.7) + f*(1.0-uRough)*0.6, 0.0, 1.0);
    c = mix(c*(1.0-0.6*uMetal), env*mix(vec3(1.0), uColor, uMetal), k);
  }
  o = vec4(c + sp, 1.0);
}`;

const LINE_VS = `#version 300 es
layout(location=0) in vec3 aPos; uniform mat4 uVP; uniform mat4 uModel; uniform vec3 uFocus; out float vDist;
void main(){ vec4 w = uModel*vec4(aPos,1.0); vDist = distance(w.xyz,uFocus); gl_Position = uVP*w; }`;

const LINE_FS = `#version 300 es
precision highp float;
uniform vec4 uColor; uniform float uFade; in float vDist; out vec4 o;
void main(){
  float f = uFade > 0.0 ? 1.0 - smoothstep(uFade*0.25, uFade, vDist) : 1.0;
  o = vec4(uColor.rgb, uColor.a*f); if(o.a < 0.01) discard;
}`;

const OUT_VS = `#version 300 es
out vec2 vUV;
void main(){ vec2 p = vec2((gl_VertexID<<1)&2, gl_VertexID&2); vUV = p; gl_Position = vec4(p*2.0-1.0, 0.0, 1.0); }`;

const OUT_FS = `#version 300 es
precision highp float;
in vec2 vUV; uniform sampler2D uMask; uniform vec2 uTexel; out vec4 o;
void main(){
  if(texture(uMask,vUV).a > 0.5) discard;
  float hit = 0.0; float act = 0.0;
  for(int i=0;i<16;i++){
    float a = float(i)*0.3927;
    vec4 s = texture(uMask, vUV + vec2(cos(a),sin(a))*uTexel*1.6);
    if(s.a > 0.5){ hit = 1.0; act = max(act, s.g); }
  }
  if(hit < 0.5) discard;
  o = act > 0.5 ? vec4(1.0,0.86,0.30,1.0) : vec4(0.98,0.5,0.05,1.0);
}`;

interface Gpu {
  key: string;
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  count: number;
  wvao: WebGLVertexArrayObject;
  wvbo: WebGLBuffer;
  wcount: number;
}

function compile(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader error");
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link error");
  const cache: Record<string, WebGLUniformLocation | null> = {};
  const u = (n: string) => (cache[n] ??= gl.getUniformLocation(p, n));
  return { p, u };
}

const IDENT = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export class Renderer {
  gl: WebGL2RenderingContext;
  private mesh;
  private line;
  private outline;
  private gpu = new Map<number, Gpu>();
  private gridMinor: { vao: WebGLVertexArrayObject; n: number };
  private gridAxis: { vao: WebGLVertexArrayObject; n: number };
  private maskFbo: WebGLFramebuffer;
  private maskTex: WebGLTexture;
  private maskDepth: WebGLRenderbuffer;
  private emptyVao: WebGLVertexArrayObject;
  private w = 0;
  private h = 0;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error("WebGL2 is not available in this browser");
    this.gl = gl;
    this.mesh = compile(gl, MESH_VS, MESH_FS);
    this.line = compile(gl, LINE_VS, LINE_FS);
    this.outline = compile(gl, OUT_VS, OUT_FS);
    this.emptyVao = gl.createVertexArray()!;

    // static grid geometry (+-50 cells) and axis lines
    const N = 50;
    const g: number[] = [];
    for (let i = -N; i <= N; i++) {
      if (i === 0) continue;
      g.push(i, -N, 0, i, N, 0, -N, i, 0, N, i, 0);
    }
    this.gridMinor = this.makeLines(new Float32Array(g));
    this.gridAxis = this.makeLines(new Float32Array([-N * 40, 0, 0, N * 40, 0, 0, 0, -N * 40, 0, 0, N * 40, 0]));

    this.maskFbo = gl.createFramebuffer()!;
    this.maskTex = gl.createTexture()!;
    this.maskDepth = gl.createRenderbuffer()!;
  }

  private makeLines(data: Float32Array) {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
    return { vao, n: data.length / 3 };
  }

  resize(w: number, h: number) {
    if (w === this.w && h === this.h) return;
    this.w = w;
    this.h = h;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.maskDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.maskFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.maskTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.maskDepth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Upload / refresh GPU buffers for every visible mesh object. */
  private sync(objects: SceneObject[]) {
    const gl = this.gl;
    const alive = new Set<number>();
    for (const o of objects) {
      if (o.kind !== "mesh") continue;
      alive.add(o.id);
      const key = objectKey(o);
      let g = this.gpu.get(o.id);
      if (g && g.key === key) continue;
      const ev = evaluate(o);
      if (!ev) continue;
      if (!g) {
        g = {
          key, count: 0, wcount: 0,
          vao: gl.createVertexArray()!, vbo: gl.createBuffer()!,
          wvao: gl.createVertexArray()!, wvbo: gl.createBuffer()!,
        };
        gl.bindVertexArray(g.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, g.vbo);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
        gl.bindVertexArray(g.wvao);
        gl.bindBuffer(gl.ARRAY_BUFFER, g.wvbo);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
        this.gpu.set(o.id, g);
      }
      g.key = key;
      gl.bindBuffer(gl.ARRAY_BUFFER, g.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, ev.buf.tris, gl.STATIC_DRAW);
      g.count = ev.buf.tris.length / 6;
      gl.bindBuffer(gl.ARRAY_BUFFER, g.wvbo);
      gl.bufferData(gl.ARRAY_BUFFER, ev.buf.wire, gl.STATIC_DRAW);
      g.wcount = ev.buf.wire.length / 3;
    }
    for (const [id, g] of this.gpu) {
      if (alive.has(id)) continue;
      gl.deleteVertexArray(g.vao);
      gl.deleteBuffer(g.vbo);
      gl.deleteVertexArray(g.wvao);
      gl.deleteBuffer(g.wvbo);
      this.gpu.delete(id);
    }
  }

  private drawMesh(o: SceneObject, view: View, mode: number, flat?: Vec3) {
    const g = this.gpu.get(o.id);
    if (!g || !g.count) return;
    const gl = this.gl;
    const m = this.mesh;
    const model = modelMatrix(o);
    gl.uniformMatrix4fv(m.u("uModel"), false, model);
    gl.uniformMatrix3fv(m.u("uNrm"), false, normalMatrix(model));
    gl.uniform3fv(m.u("uColor"), o.material.color);
    gl.uniform1f(m.u("uRough"), o.material.roughness);
    gl.uniform1f(m.u("uMetal"), o.material.metallic);
    gl.uniform1i(m.u("uMode"), mode);
    if (flat) gl.uniform3fv(m.u("uFlat"), flat);
    gl.bindVertexArray(g.vao);
    gl.drawArrays(gl.TRIANGLES, 0, g.count);
    void view;
  }

  private setMeshCommon(view: View) {
    const gl = this.gl;
    const m = this.mesh;
    gl.useProgram(m.p);
    gl.uniformMatrix4fv(m.u("uVP"), false, view.vp);
    gl.uniform3fv(m.u("uEye"), view.eye);
    gl.uniform3fv(m.u("uRight"), view.right);
    gl.uniform3fv(m.u("uUp"), view.up);
    gl.uniform3fv(m.u("uFwd"), view.fwd);
  }

  private drawLines(vao: WebGLVertexArrayObject, n: number, model: M4, color: number[], fade: number, view: View, focus: Vec3) {
    const gl = this.gl;
    const l = this.line;
    gl.uniformMatrix4fv(l.u("uModel"), false, model);
    gl.uniform4fv(l.u("uColor"), color);
    gl.uniform1f(l.u("uFade"), fade);
    gl.uniform3fv(l.u("uFocus"), focus);
    void view;
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.LINES, 0, n);
  }

  render(state: SceneState, view: View, opts: DrawOpts) {
    const gl = this.gl;
    this.sync(state.objects);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.w, this.h);
    gl.clearColor(0.235, 0.235, 0.247, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const visible = state.objects.filter((o) => o.visible && o.kind === "mesh");
    const sel = new Set(state.selection);

    // --- grid
    if (opts.grid) {
      const l = this.line;
      gl.useProgram(l.p);
      gl.uniformMatrix4fv(l.u("uVP"), false, view.vp);
      gl.depthMask(false);
      const span = opts.ortho ? view.halfH * 2 : opts.dist;
      const step = Math.pow(10, Math.floor(Math.log10(Math.max(0.01, span * 0.22))));
      const sc = (s: number) => new Float32Array([s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      this.drawLines(this.gridMinor.vao, this.gridMinor.n, sc(step), [0.5, 0.5, 0.55, 0.16], step * 48, view, opts.target);
      this.drawLines(this.gridMinor.vao, this.gridMinor.n, sc(step * 10), [0.6, 0.6, 0.66, 0.2], step * 480, view, opts.target);
      gl.uniform4fv(l.u("uColor"), [0.86, 0.27, 0.32, 0.8]);
      gl.uniform1f(l.u("uFade"), 0);
      gl.uniformMatrix4fv(l.u("uModel"), false, IDENT);
      gl.bindVertexArray(this.gridAxis.vao);
      gl.drawArrays(gl.LINES, 0, 2);
      gl.uniform4fv(l.u("uColor"), [0.52, 0.8, 0.22, 0.8]);
      gl.drawArrays(gl.LINES, 2, 2);
      gl.depthMask(true);
    }

    // --- solid faces
    if (opts.shading !== "wire") {
      this.setMeshCommon(view);
      gl.disable(gl.BLEND);
      if (opts.overlayWire) {
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(1, 1);
      }
      for (const o of visible) this.drawMesh(o, view, opts.shading === "material" ? 1 : 0);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.enable(gl.BLEND);
    }

    // --- wire
    if (opts.shading === "wire" || opts.overlayWire) {
      const l = this.line;
      gl.useProgram(l.p);
      gl.uniformMatrix4fv(l.u("uVP"), false, view.vp);
      for (const o of visible) {
        const g = this.gpu.get(o.id);
        if (!g || !g.wcount) continue;
        const s = sel.has(o.id);
        const col =
          opts.shading === "wire"
            ? s ? [1, 0.62, 0.15, 1] : [0.82, 0.84, 0.9, 0.85]
            : s ? [1, 0.62, 0.15, 0.9] : [0, 0, 0, 0.35];
        this.drawLines(g.wvao, g.wcount, modelMatrix(o), col, 0, view, opts.target);
      }
    }

    // --- selection outline (depth-aware mask + edge detect)
    const selected = visible.filter((o) => sel.has(o.id));
    if (selected.length) {
      this.setMeshCommon(view);
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.maskFbo);
      gl.viewport(0, 0, this.w, this.h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.colorMask(false, false, false, false);
      gl.depthFunc(gl.LESS);
      for (const o of visible) this.drawMesh(o, view, 3, [0, 0, 0]);
      gl.colorMask(true, true, true, true);
      gl.depthFunc(gl.LEQUAL);
      for (const o of selected) if (o.id !== state.active) this.drawMesh(o, view, 3, [1, 0, 0]);
      for (const o of selected) if (o.id === state.active) this.drawMesh(o, view, 3, [0, 1, 0]);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.w, this.h);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(this.outline.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
      gl.uniform1i(this.outline.u("uMask"), 0);
      gl.uniform2f(this.outline.u("uTexel"), 1 / this.w, 1 / this.h);
      gl.bindVertexArray(this.emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindVertexArray(null);
  }
}
