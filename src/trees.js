// A MapLibre custom layer that draws low-poly 3D trees with WebGL2 instancing.
//
// It renders in "3d" mode, so it shares the depth buffer with the fill-extrusion buildings and
// trees and buildings hide each other correctly. Each tree is a hexagonal trunk plus a lumpy,
// faceted icosphere crown, with a soft blob shadow cast away from the sun.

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
out vec3 v_pos;
out vec3 v_normal;
out vec3 v_center;
out float v_part;
out float v_seed;
out float v_rel;

void main() {
  float h = a_inst0.z * u_grow;
  float w = a_inst0.w * u_grow;
  float rz = w * 0.5 * a_inst1.z;
  float crownZ = max(h - rz, h * 0.42);
  float c = cos(a_inst1.x), s = sin(a_inst1.x);
  mat2 rot = mat2(c, s, -s, c);

  vec3 p;
  vec3 n = a_normal;
  if (a_pos.w < 0.5) {
    float r = (0.16 + a_inst0.z * 0.013) * u_grow;
    p = vec3(a_pos.xy * r, a_pos.z * crownZ);
    v_rel = -1.0;
  } else {
    vec3 scale = vec3(w * 0.5, w * 0.5, rz);
    // Lumpy crown: wobble each vertex by a hash of its direction and the tree's seed. Shared
    // corners get the same wobble, so the mesh stays watertight.
    float wobble = 1.0 + 0.14 * sin(dot(a_pos.xyz, vec3(12.9898, 78.233, 37.719)) * 3.1 + a_inst1.y * 61.0);
    p = a_pos.xyz * scale * wobble + vec3(0.0, 0.0, crownZ);
    v_rel = a_pos.z;
  }
  p.xy = rot * p.xy;
  n.xy = rot * n.xy;

  vec3 world = p + vec3(a_inst0.xy, 0.0);
  v_pos = world;
  v_normal = n;
  v_center = vec3(a_inst0.xy, crownZ);
  v_part = a_pos.w;
  v_seed = a_inst1.y;
  gl_Position = u_matrix * vec4(world, 1.0);
}`;

const TREE_FRAGMENT = `#version 300 es
precision highp float;
in vec3 v_pos;
in vec3 v_normal;
in vec3 v_center;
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
  vec3 n;
  vec3 base;
  float ao = 1.0;
  if (v_part > 0.5) {
    // Faceted look: the true face normal from screen-space derivatives, pointed outwards.
    n = normalize(cross(dFdx(v_pos), dFdy(v_pos)));
    if (dot(n, v_pos - v_center) < 0.0) n = -n;
    base = leaf(v_seed);
    ao = mix(0.55, 1.0, smoothstep(-0.9, 0.5, v_rel));
  } else {
    n = normalize(v_normal);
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
out vec2 v_uv;

void main() {
  float h = a_inst0.z * u_grow;
  float w = a_inst0.w * u_grow;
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

function icosphere() {
  const t = (1 + Math.sqrt(5)) / 2;
  let verts = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
    [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map((v) => {
    const l = Math.hypot(...v);
    return v.map((x) => x / l);
  });
  let faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2],
    [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5],
    [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  // One subdivision: 80 faces.
  const cache = new Map();
  const mid = (a, b) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (!cache.has(key)) {
      const m = verts[a].map((x, i) => (x + verts[b][i]) / 2);
      const l = Math.hypot(...m);
      verts.push(m.map((x) => x / l));
      cache.set(key, verts.length - 1);
    }
    return cache.get(key);
  };
  faces = faces.flatMap(([a, b, c]) => {
    const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
    return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]];
  });
  return { verts, faces };
}

function buildTreeMesh() {
  const data = [];
  const push = (p, part, n) => data.push(p[0], p[1], p[2], part, n[0], n[1], n[2]);

  // Trunk: open hexagonal prism, z 0..1.
  const sides = 6;
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
    const p0 = [Math.cos(a0), Math.sin(a0)], p1 = [Math.cos(a1), Math.sin(a1)];
    const am = (a0 + a1) / 2, n = [Math.cos(am), Math.sin(am), 0];
    const quad = [[...p0, 0], [...p1, 0], [...p1, 1], [...p0, 0], [...p1, 1], [...p0, 1]];
    for (const q of quad) push(q, 0, n);
  }

  // Crown: unit icosphere (normals are recomputed per-fragment).
  const { verts, faces } = icosphere();
  for (const face of faces) for (const index of face) push(verts[index], 1, verts[index]);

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

function multiply(a, b) {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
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
    if (this.pending) this.setTrees(this.pending);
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
  setTrees(data) {
    if (!this.gl || this.disabled) {
      this.pending = data;
      return;
    }
    this.pending = null;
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
    const grow = Math.min(Math.max((zoom - 14) / 1.2, 0), 1);
    if (grow <= 0) return;

    const projection = args?.defaultProjectionData?.mainMatrix ?? args?.modelViewProjectionMatrix ?? args;
    const matrix = new Float32Array(multiply(projection, LOCAL_TO_MERCATOR));

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.STENCIL_TEST);

    // Soft ground shadows: blended, depth-tested against buildings, not written to depth.
    const shadow = this.shadowProgram;
    gl.useProgram(shadow.program);
    gl.uniformMatrix4fv(shadow.uniforms.u_matrix, false, matrix);
    gl.uniform3fv(shadow.uniforms.u_sun, this.sun);
    gl.uniform1f(shadow.uniforms.u_grow, grow);
    gl.uniform1f(shadow.uniforms.u_alpha, this.night ? 0.12 : 0.2);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindVertexArray(this.shadowVao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);

    // Trees: opaque, written to depth.
    const tree = this.treeProgram;
    gl.useProgram(tree.program);
    gl.uniformMatrix4fv(tree.uniforms.u_matrix, false, matrix);
    gl.uniform3fv(tree.uniforms.u_sun, this.sun);
    gl.uniform1f(tree.uniforms.u_grow, grow);
    gl.uniform1f(tree.uniforms.u_night, this.night ? 1 : 0);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.bindVertexArray(this.treeVao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, this.meshCount, this.count);

    gl.bindVertexArray(null);
  }
}
