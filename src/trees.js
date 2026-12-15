// A MapLibre custom layer that draws low-poly 3D trees with WebGL2 instancing.
//
// It renders in "3d" mode, so it shares the depth buffer with the fill-extrusion buildings and
// trees and buildings hide each other correctly. Each tree is a 4-sided trunk plus an organic
// 20-face icosahedron crown with precomputed flat normals, backface culling, and soft day shadows.

import { ORIGIN_MERC, METER } from "./placement.js";

const FLOATS_PER_TREE = 8;

const TREE_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec4 a_pos;      // xyz unit-space position, w = part (0 trunk, 1 crown)
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec4 a_inst0;    // x, y (local metres), height, crown width
layout(location = 3) in vec4 a_inst1;    // rotation, seed, crown flatness, kind
uniform mat4 u_matrix;
uniform float u_grow;
uniform vec2 u_center;
uniform vec2 u_fade;
out vec3 v_normal;
out float v_part;
out float v_seed;
out float v_rel;

void main() {
  float edge = 1.0 - smoothstep(u_fade.x, u_fade.y, length(a_inst0.xy - u_center));
  float g = u_grow * edge;
  float h = a_inst0.z * g;
  float w = a_inst0.w * g;
  float rz = w * 0.5 * a_inst1.z;
  float crownZ = max(h - rz, h * 0.42);
  float c = cos(a_inst1.x), s = sin(a_inst1.x);
  mat2 rot = mat2(c, s, -s, c);

  vec3 p;
  vec3 n;
  if (a_pos.w < 0.5) {
    float r = (0.16 + a_inst0.z * 0.013) * g;
    p = vec3(a_pos.xy * r, a_pos.z * crownZ);
    n = a_normal;
    v_rel = -1.0;
  } else {
    vec3 scale = vec3(w * 0.5, w * 0.5, rz);
    p = a_pos.xyz * scale + vec3(0.0, 0.0, crownZ);
    n = normalize(a_normal / vec3(1.0, 1.0, a_inst1.z));
    v_rel = a_pos.z;
  }
  p.xy = rot * p.xy;
  n.xy = rot * n.xy;

  vec3 world = p + vec3(a_inst0.xy, 0.0);
  v_normal = n;
  v_part = a_pos.w;
  v_seed = a_inst1.y;
  gl_Position = u_matrix * vec4(world, 1.0);
}`;

const TREE_FRAGMENT = `#version 300 es
precision highp float;
in vec3 v_normal;
in float v_part;
in float v_seed;
in float v_rel;
uniform vec3 u_sun;
uniform float u_night;
out vec4 fragColor;

vec3 leaf(float seed) {
  vec3 a = vec3(0.30, 0.55, 0.25);
  vec3 b = vec3(0.22, 0.47, 0.22);
  vec3 c = vec3(0.40, 0.62, 0.28);
  vec3 d = vec3(0.18, 0.40, 0.21);
  float t = fract(seed * 7.13) * 4.0;
  return t < 1.0 ? mix(a, b, t) : t < 2.0 ? mix(b, c, t - 1.0) : t < 3.0 ? mix(c, d, t - 2.0) : mix(d, a, t - 3.0);
}

void main() {
  vec3 n = normalize(v_normal);
  vec3 base;
  float ao;
  if (v_part > 0.5) {
    base = leaf(v_seed);
    ao = mix(0.55, 1.0, smoothstep(-0.9, 0.5, v_rel));
  } else {
    base = vec3(0.42, 0.31, 0.22);
    ao = 0.8;
  }

  float diffuse = max(dot(n, u_sun), 0.0);
  vec3 sky = mix(vec3(0.62, 0.70, 0.78), vec3(0.20, 0.26, 0.38), u_night);
  vec3 ground = mix(vec3(0.36, 0.34, 0.28), vec3(0.06, 0.07, 0.09), u_night);
  vec3 ambient = mix(ground, sky, n.z * 0.5 + 0.5);
  vec3 sunColor = mix(vec3(1.0, 0.96, 0.88), vec3(0.32, 0.40, 0.58), u_night);
  vec3 color = base * (ambient * 0.75 + sunColor * diffuse * 0.85) * ao;
  color = mix(color, color * vec3(0.55, 0.65, 0.85), u_night * 0.6);
  fragColor = vec4(color, 1.0);
}`;

const SHADOW_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;
layout(location = 2) in vec4 a_inst0;
layout(location = 3) in vec4 a_inst1;
uniform mat4 u_matrix;
uniform vec3 u_sun;
uniform float u_grow;
uniform vec2 u_center;
uniform vec2 u_fade;
out vec2 v_uv;

void main() {
  float edge = 1.0 - smoothstep(u_fade.x, u_fade.y, length(a_inst0.xy - u_center));
  float g = u_grow * edge;
  float h = a_inst0.z * g;
  float w = a_inst0.w * g;
  float rz = w * 0.5 * a_inst1.z;
  float crownZ = max(h - rz, h * 0.42);
  vec2 offset = -u_sun.xy / max(u_sun.z, 0.3) * crownZ * 0.85;
  float radius = w * 0.58;
  vec2 stretch = a_corner * radius + normalize(-u_sun.xy) * dot(a_corner, normalize(-u_sun.xy)) * radius * 0.25;
  v_uv = a_corner;
  gl_Position = u_matrix * vec4(a_inst0.xy + offset + stretch, 0.05, 1.0);
}`;

const SHADOW_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform float u_alpha;
out vec4 fragColor;

void main() {
  float d = length(v_uv);
  float a = (1.0 - smoothstep(0.45, 1.0, d)) * u_alpha;
  fragColor = vec4(0.0, 0.02, 0.0, 1.0) * a;
}`;

// --- Geometry ------------------------------------------------------------------------------

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function icosahedron() {
  const t = (1 + Math.sqrt(5)) / 2;
  const verts = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
    [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map((v) => {
    const l = Math.hypot(...v);
    const u = v.map((x) => x / l);
    const wobble = 1 + 0.08 * Math.sin(u[0] * 12.9898 + u[1] * 78.233 + u[2] * 37.719);
    return [u[0] * wobble, u[1] * wobble, u[2] * wobble];
  });
  const faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2],
    [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5],
    [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  return { verts, faces };
}

export function buildTreeMesh() {
  const data = [];
  const push = (p, part, n) => data.push(p[0], p[1], p[2], part, n[0], n[1], n[2]);

  // Emit a triangle wound CCW in MapLibre's left-handed Mercator frame (det < 0) with outward normal.
  const emitTri = (p0, p1, p2, outward, part) => {
    let a = p0, b = p1, c = p2;
    let cr = cross(sub(b, a), sub(c, a));
    if (dot(cr, outward) > 0) {
      b = p2;
      c = p1;
      cr = [-cr[0], -cr[1], -cr[2]];
    }
    const len = Math.hypot(cr[0], cr[1], cr[2]) || 1;
    const n = [-cr[0] / len, -cr[1] / len, -cr[2] / len];
    push(a, part, n);
    push(b, part, n);
    push(c, part, n);
  };

  // Trunk: 4-sided prism, z 0..1 (8 triangles).
  const sides = 4;
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2 + Math.PI / 4;
    const a1 = ((i + 1) / sides) * Math.PI * 2 + Math.PI / 4;
    const p0 = [Math.cos(a0), Math.sin(a0), 0];
    const p1 = [Math.cos(a1), Math.sin(a1), 0];
    const p2 = [Math.cos(a1), Math.sin(a1), 1];
    const p3 = [Math.cos(a0), Math.sin(a0), 1];
    const am = (a0 + a1) / 2;
    const outward = [Math.cos(am), Math.sin(am), 0];
    emitTri(p0, p1, p2, outward, 0);
    emitTri(p0, p2, p3, outward, 0);
  }

  // Crown: 20-face organic icosahedron (20 triangles).
  const { verts, faces } = icosahedron();
  for (const [ia, ib, ic] of faces) {
    const p0 = verts[ia], p1 = verts[ib], p2 = verts[ic];
    const outward = [p0[0] + p1[0] + p2[0], p0[1] + p1[1] + p2[1], p0[2] + p1[2] + p2[2]];
    emitTri(p0, p1, p2, outward, 1);
  }

  return { data: new Float32Array(data), count: data.length / 7 };
}

// --- GL helpers ----------------------------------------------------------------------------

function program(gl, vertex, fragment) {
  const result = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(result, shader);
  }
  gl.linkProgram(result);
  if (!gl.getProgramParameter(result, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(result));
  const uniforms = {};
  const count = gl.getProgramParameter(result, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const name = gl.getActiveUniform(result, i).name;
    uniforms[name] = gl.getUniformLocation(result, name);
  }
  return { program: result, uniforms };
}

function multiply(a, b, out64, out32) {
  for (let c = 0; c < 4; c++) {
    const c4 = c * 4;
    for (let r = 0; r < 4; r++) {
      out64[c4 + r] = a[r] * b[c4] + a[4 + r] * b[c4 + 1] + a[8 + r] * b[c4 + 2] + a[12 + r] * b[c4 + 3];
    }
  }
  out32.set(out64);
}

// Local metres -> mercator: translate to the origin, then scale metres to mercator units.
const LOCAL_TO_MERCATOR = new Float64Array([
  METER, 0, 0, 0,
  0, METER, 0, 0,
  0, 0, METER, 0,
  ORIGIN_MERC[0], ORIGIN_MERC[1], 0, 1,
]);

// --- Layer ---------------------------------------------------------------------------------

export class TreeLayer {
  constructor(id = "trees") {
    this.id = id;
    this.type = "custom";
    this.renderingMode = "3d";
    this.count = 0;
    this.night = false;
    this.visible = true;
    this.fadeCenter = [0, 0];
    this.fadeRange = [1e6, 1e6 + 1];
    this._m64 = new Float64Array(16);
    this._m32 = new Float32Array(16);
    // Direction towards the sun in local metres (x east, y south, z up): high, from the north-west.
    const sun = [-0.45, -0.55, 0.85];
    const l = Math.hypot(...sun);
    this.sun = sun.map((x) => x / l);
  }

  onAdd(map, gl) {
    this.map = map;
    this.gl = gl;
    if (typeof WebGL2RenderingContext === "undefined" || !(gl instanceof WebGL2RenderingContext)) {
      console.warn("Trees need WebGL2; skipping.");
      this.disabled = true;
      return;
    }

    this.treeProgram = program(gl, TREE_VERTEX, TREE_FRAGMENT);
    this.shadowProgram = program(gl, SHADOW_VERTEX, SHADOW_FRAGMENT);
    this.instances = gl.createBuffer();

    const mesh = buildTreeMesh();
    this.meshCount = mesh.count;
    this.treeVao = gl.createVertexArray();
    gl.bindVertexArray(this.treeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, mesh.data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 16);
    this.bindInstances(gl);

    this.shadowVao = gl.createVertexArray();
    gl.bindVertexArray(this.shadowVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    this.bindInstances(gl);

    gl.bindVertexArray(null);
    if (this.pending) {
      this.setTrees(this.pending.data, this.pending.center, this.pending.fadeStart, this.pending.fadeEnd);
    }
  }

  bindInstances(gl) {
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    const stride = FLOATS_PER_TREE * 4;
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(3, 1);
  }

  /** @param data Float32Array, FLOATS_PER_TREE per tree (see placement.js) */
  setTrees(data, center = [0, 0], fadeStart = 1e6, fadeEnd = 1e6 + 1) {
    if (!this.gl || this.disabled) {
      this.pending = { data, center, fadeStart, fadeEnd };
      return;
    }
    this.pending = null;
    this.fadeCenter = center;
    this.fadeRange = [fadeStart, fadeEnd];
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.count = data.length / FLOATS_PER_TREE;
    this.map.triggerRepaint();
  }

  setNight(night) {
    this.night = night;
    this.map?.triggerRepaint();
  }

  setVisible(visible) {
    this.visible = visible;
    this.map?.triggerRepaint();
  }

  render(gl, args) {
    if (this.disabled || !this.visible || !this.count) return;
    const zoom = this.map.getZoom();
    const grow = Math.min(Math.max((zoom - 15.0) / 0.8, 0), 1);
    if (grow <= 0) return;

    const projection = args?.defaultProjectionData?.mainMatrix ?? args?.modelViewProjectionMatrix ?? args;
    multiply(projection, LOCAL_TO_MERCATOR, this._m64, this._m32);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.STENCIL_TEST);

    // Soft ground shadows in daytime when zoomed in enough to see them.
    if (!this.night && zoom >= 15.4) {
      const shadow = this.shadowProgram;
      const alpha = Math.min((zoom - 15.4) / 0.6, 1) * 0.2;
      gl.disable(gl.CULL_FACE);
      gl.useProgram(shadow.program);
      gl.uniformMatrix4fv(shadow.uniforms.u_matrix, false, this._m32);
      gl.uniform3fv(shadow.uniforms.u_sun, this.sun);
      gl.uniform1f(shadow.uniforms.u_grow, grow);
      gl.uniform2fv(shadow.uniforms.u_center, this.fadeCenter);
      gl.uniform2fv(shadow.uniforms.u_fade, this.fadeRange);
      gl.uniform1f(shadow.uniforms.u_alpha, alpha);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.bindVertexArray(this.shadowVao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);
    }

    // Trees: opaque, backface-culled, written to depth.
    const tree = this.treeProgram;
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    gl.useProgram(tree.program);
    gl.uniformMatrix4fv(tree.uniforms.u_matrix, false, this._m32);
    gl.uniform3fv(tree.uniforms.u_sun, this.sun);
    gl.uniform1f(tree.uniforms.u_grow, grow);
    gl.uniform2fv(tree.uniforms.u_center, this.fadeCenter);
    gl.uniform2fv(tree.uniforms.u_fade, this.fadeRange);
    gl.uniform1f(tree.uniforms.u_night, this.night ? 1 : 0);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.bindVertexArray(this.treeVao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, this.meshCount, this.count);

    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(null);
  }
}
