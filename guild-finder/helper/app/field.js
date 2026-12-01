// The background: a slow rainbow mesh gradient drawn by one WebGL fragment shader, at a fraction of screen
// resolution (the field is soft, so it costs little). It pauses while the tab is hidden and holds still for
// prefers-reduced-motion. Without WebGL the body's CSS gradient stays as the background.
const canvas = document.getElementById("field");
const gl = canvas.getContext("webgl", { antialias: false, alpha: false, premultipliedAlpha: false });
const SCALE = 0.35; // render size relative to CSS pixels
const FRAME_MS = 1000 / 30;

const VERTEX = `attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
const FRAGMENT = `precision mediump float;
uniform vec2 res; uniform float t;
// Stripe-like palette: magenta, violet, sky, amber, over near-black.
const vec3 C1 = vec3(0.937, 0.0, 0.561);
const vec3 C2 = vec3(0.439, 0.220, 1.0);
const vec3 C3 = vec3(0.431, 0.765, 0.957);
const vec3 C4 = vec3(1.0, 0.729, 0.153);
void main() {
  vec2 uv = gl_FragCoord.xy / res;
  vec2 p = vec2(uv.x * res.x / res.y, uv.y) * 1.6;
  float s = t * 0.045;
  // Domain warp: two layers of slow sine flow bend the plane, so the bands fold like silk.
  p += 0.55 * vec2(sin(p.y * 1.3 + s * 1.7), cos(p.x * 1.1 - s * 1.3));
  p += 0.32 * vec2(sin(p.y * 2.3 - s * 1.1 + 1.7), cos(p.x * 1.9 + s * 0.9));
  float a = 0.5 + 0.5 * sin(p.x * 1.2 + s);
  float b = 0.5 + 0.5 * cos(p.y * 1.4 - s * 0.8);
  float c = 0.5 + 0.5 * sin((p.x + p.y) * 0.9 + s * 0.6);
  vec3 col = mix(mix(C1, C2, a), mix(C3, C4, b), c * 0.85);
  // Keep it a glow, not a poster: dim it, sink the edges and the top-left where the header sits.
  float vignette = smoothstep(1.25, 0.25, length(uv - vec2(0.55, 0.45)));
  col *= 0.50 + 0.40 * vignette;
  col = mix(vec3(0.027, 0.031, 0.051), col, 0.94);
  gl_FragColor = vec4(col, 1.0);
}`;

function compile(type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || "shader failed");
  return shader;
}

function start() {
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const res = gl.getUniformLocation(program, "res");
  const time = gl.getUniformLocation(program, "t");

  const resize = () => {
    canvas.width = Math.max(2, Math.round(innerWidth * SCALE));
    canvas.height = Math.max(2, Math.round(innerHeight * SCALE));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(res, canvas.width, canvas.height);
  };
  // A fixed offset so the still frame (reduced motion) lands on a full, balanced spread of color.
  const draw = (seconds) => {
    gl.uniform1f(time, seconds + 40);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  resize();
  addEventListener("resize", () => {
    resize();
    draw(performance.now() / 1000);
  });

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let last = 0;
  const loop = (now) => {
    if (!document.hidden && !still.matches && now - last >= FRAME_MS) {
      last = now;
      draw(now / 1000);
    }
    requestAnimationFrame(loop);
  };
  draw(0);
  canvas.classList.add("on");
  requestAnimationFrame(loop);
}

if (gl) {
  try {
    start();
  } catch {
    canvas.remove();
  }
} else {
  canvas.remove();
}
