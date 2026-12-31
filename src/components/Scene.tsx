"use client";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useLoader, useThree } from "@react-three/fiber";
import { Environment, Lightformer, PerformanceMonitor } from "@react-three/drei";
import { SVGLoader } from "three/examples/jsm/loaders/SVGLoader.js";
import * as THREE from "three";
import { mood, moods } from "./mood";
import { MORPH, unpackDM, type DM } from "./dmGeometry";
import { HIT_LIFE, levels, updateLevels } from "./audio";

// shortcut: r3f 9.x still builds a THREE.Clock internally (deprecated since r183); drop that one
// warning and forward everything else. Remove once r3f v10 is stable and installed.
THREE.setConsoleFunction((type: "log" | "warn" | "error", message: string, ...params: unknown[]) => {
  if (message.startsWith("THREE.Clock:")) return;
  console[type](message, ...params);
});

// blocky plasma on a curved CRT: barrel warp, scanlines, phosphor mask, power-on intro.
// Each channel paints its own picture (see channels.ts), after a burst of static
const thermalRamp = /* glsl */ `
  vec3 thermal(float t) {
    vec3 c = mix(vec3(0.03, 0.02, 0.16), vec3(0.45, 0.04, 0.55), smoothstep(0.0, 0.3, t));
    c = mix(c, vec3(0.96, 0.27, 0.16), smoothstep(0.25, 0.55, t));
    c = mix(c, vec3(1.0, 0.78, 0.15), smoothstep(0.5, 0.8, t));
    return mix(c, vec3(1.0, 0.98, 0.85), smoothstep(0.8, 1.0, t));
  }
`;

// the four greens of the first handheld console, dithered with a 4x4 Bayer matrix
const handheld = /* glsl */ `
  float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
  float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
  vec3 handheld(float v, vec2 pixel) {
    float i = floor(clamp(v, 0.0, 0.999) * 3.0 + bayer4(pixel));
    if (i < 1.0) return vec3(0.059, 0.22, 0.059);
    if (i < 2.0) return vec3(0.188, 0.384, 0.188);
    if (i < 3.0) return vec3(0.545, 0.675, 0.059);
    return vec3(0.608, 0.737, 0.059);
  }
`;

const spectrum = /* glsl */ `
  vec3 spectrum(float t) { return 0.5 + 0.5 * cos(6.2832 * (t + vec3(0.0, 0.33, 0.67))); }
`;

// uSwitch once a channel is fully tuned in; reduced motion starts there and skips the static
const TUNED = 10;
// seconds since the last channel change, shared by the page and the mark so they lose signal together
const uSwitch = { value: TUNED };

// how far each strip of the picture slips sideways while the signal is lost, in fractions of the screen
const tear = /* glsl */ `
  float tear(float y, float time, float since) {
    float strip = floor(y * 28.0) + floor(time * 20.0) * 31.0;
    float slip = fract(sin(strip * 12.9898) * 43758.5453) - 0.5;
    return slip * abs(slip) * 0.5 * (1.0 - smoothstep(0.25, 0.8, since));
  }
`;

const crtFragment = /* glsl */ `
  uniform float uTime;
  uniform float uBoot;
  uniform vec2 uRes;
  uniform vec2 uMouse;
  uniform vec3 uColor;
  uniform int uStyle;
  uniform float uSwitch;
  uniform float uHit;
  uniform float uPower;
  varying vec2 vUv;

  // the ring a hit in the music sends out from the mark, set once per pixel in main
  float shock = 0.0;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  ${tear}

  vec2 curve(vec2 uv) {
    uv = uv * 2.0 - 1.0;
    uv *= 1.0 + pow(abs(uv.yx) / vec2(5.5, 4.5), vec2(2.0));
    return uv * 0.5 + 0.5;
  }

  float plasma(vec2 p, float t) {
    p += (uMouse - 0.5) * 0.6;
    float v = sin(p.x * 3.0 + t) + sin(p.y * 2.3 - t * 0.7)
            + sin((p.x + p.y) * 2.0 + t * 0.5) + sin(length(p - 0.5) * 6.0 - t * 1.3);
    // riding on the plasma, the ring comes out in each channel's own style: heat, ink dots, pixels...
    return v * 0.25 + 0.5 + shock * 0.45;
  }

  float sampleBlocks(vec2 uv) {
    float block = 90.0;
    vec2 cell = floor(uv * vec2(block * uRes.x / uRes.y, block)) / vec2(block * uRes.x / uRes.y, block);
    float v = plasma(cell * vec2(uRes.x / uRes.y, 1.0) * 1.4, uTime * 0.35);
    return smoothstep(0.45, 0.75, v);
  }

  ${thermalRamp}

  ${handheld}
  ${spectrum}

  // blueprint: a fine grid with a stronger line every fifth
  vec3 blueprint(vec2 uv) {
    vec2 p = (uv - 0.5) * uRes;
    vec2 fine = step(mod(p, 24.0), vec2(1.0));
    vec2 bold = step(mod(p, 120.0), vec2(1.0));
    float glow = plasma(uv * vec2(uRes.x / uRes.y, 1.0) * 1.4, uTime * 0.35);
    float line = max(max(fine.x, fine.y) * 0.1, max(bold.x, bold.y) * 0.22);
    return mix(vec3(0.05, 0.17, 0.44), vec3(0.08, 0.24, 0.56), glow) + line;
  }

  // 8-bit: big pixels of the plasma, only ever the two light greens so the text stays readable
  vec3 cartridge(vec2 uv) {
    vec2 pixel = floor(uv * uRes / 6.0);
    float v = plasma(pixel * 6.0 / uRes.y * 1.4, uTime * 0.35);
    return handheld(0.7 + 0.3 * smoothstep(0.75, 0.35, v), pixel);
  }

  // hologram: the plasma folded into itself, like oil on water
  vec3 oil(vec2 uv) {
    vec2 p = uv * vec2(uRes.x / uRes.y, 1.0) * 1.2;
    float t = uTime * 0.25;
    p += 0.35 * vec2(sin(p.y * 4.0 + t), cos(p.x * 3.0 - t));
    p += 0.2 * vec2(sin(p.y * 7.0 - t * 1.3), cos(p.x * 6.0 + t));
    return spectrum(plasma(p, t) * 1.3 + t * 0.2);
  }

  // terminal: columns of characters-sized blocks falling at their own speed, each with a tail
  float rain(vec2 uv) {
    vec2 cell = floor(uv * uRes / vec2(9.0, 14.0));
    float seed = hash(vec2(cell.x, 3.0));
    float head = fract(cell.y * 0.018 + uTime * (0.08 + seed * 0.16) + seed * 7.0);
    vec2 local = fract(uv * uRes / vec2(9.0, 14.0));
    float block = step(0.2, local.x) * step(0.25, local.y);
    float flick = 0.4 + 0.6 * hash(cell + floor(uTime * 6.0 + seed * 9.0));
    return pow(1.0 - head, 5.0) * step(0.45, seed) * block * flick;
  }

  // print: ink dots on paper, their size following the plasma
  vec3 paper(vec2 uv) {
    vec2 p = mat2(0.7071, -0.7071, 0.7071, 0.7071) * (uv * uRes) / 7.0;
    float v = plasma(uv * vec2(uRes.x / uRes.y, 1.0) * 1.4, uTime * 0.35);
    float ink = 1.0 - smoothstep(-0.08, 0.08, length(fract(p) - 0.5) - 0.38 * smoothstep(0.45, 0.95, v));
    return mix(vec3(0.914, 0.894, 0.855), vec3(0.76, 0.73, 0.68), ink);
  }

  void main() {
    vec2 uv = curve(vUv);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { vec3 edge = uStyle == 3 ? vec3(0.914, 0.894, 0.855) : uStyle == 4 ? vec3(0.05, 0.17, 0.44) : uStyle == 5 ? vec3(0.608, 0.737, 0.059) : vec3(0.0);
      gl_FragColor = vec4(edge, 1.0);
      return; }

    uv.x += tear(vUv.y, uTime, uSwitch);

    vec2 away = (vUv - vec2(0.5, 0.57)) * vec2(uRes.x / uRes.y, 1.0);
    float dist = length(away);
    float front = (dist - 0.15 - uHit * 2.4) * 7.0;
    shock = exp(-front * front) * uPower * (1.0 - smoothstep(0.3, 1.0, uHit / ${HIT_LIFE.toFixed(1)}));
    uv -= away / max(dist, 0.001) * shock * 0.05;

    // chromatic split, stronger at the edges like a real tube
    float ca = 0.002 + 0.004 * length(vUv - 0.5);
    vec3 col = vec3(sampleBlocks(uv + vec2(ca, 0.0)), sampleBlocks(uv), sampleBlocks(uv - vec2(ca, 0.0)));
    col *= uColor * 0.32;

    if (uStyle == 1) {
      float heat = plasma(uv * vec2(uRes.x / uRes.y, 1.0) * 1.4, uTime * 0.35);
      col = thermal(heat * 0.62) * 0.55;
    }
    if (uStyle == 2) col = vec3(0.25, 1.0, 0.45) * (rain(uv) * 0.45 + shock * 0.12);
    if (uStyle == 6) col = oil(uv) * 0.3;

    // changing channel: a burst of static covers the swap
    float snow = hash(floor(uv * uRes / 3.0) + floor(uTime * 30.0));
    float tuned = smoothstep(0.2, 0.7, uSwitch);
    // a dark bar rolls down the snow, as when the picture loses vertical hold
    snow *= 0.45 + 0.55 * smoothstep(0.0, 0.25, abs(fract(uv.y + uSwitch * 2.2) - 0.5));
    // paper and the handheld are not CRTs: no scanlines, mask or vignette
    if (uStyle >= 3 && uStyle <= 5) {
      vec3 page = uStyle == 3 ? paper(uv) : uStyle == 4 ? blueprint(uv) : cartridge(uv);
      vec3 noise = uStyle == 4 ? vec3(snow * 0.4) : vec3(0.55 + snow * 0.45);
      gl_FragColor = vec4(mix(noise, page, tuned), 1.0);
      return;
    }
    col = mix(vec3(snow * 0.4), col, tuned);

    float scan = 0.75 + 0.25 * sin(uv.y * uRes.y * 1.5);
    float px = mod(gl_FragCoord.x, 3.0);
    vec3 mask = vec3(px < 1.0 ? 1.0 : 0.7, px >= 1.0 && px < 2.0 ? 1.0 : 0.7, px >= 2.0 ? 1.0 : 0.7);
    float flicker = 0.97 + 0.03 * sin(uTime * 60.0);
    float vignette = pow(16.0 * uv.x * uv.y * (1.0 - uv.x) * (1.0 - uv.y), 0.35);

    // power-on: a bright line opens vertically once the 3D is ready (uBoot < 0 = still off)
    float on = uBoot < 0.0 ? 0.0 : smoothstep(0.0, 1.2, uBoot);
    float open = step(abs(uv.y - 0.5), on * 0.5 + 0.002);
    float line = uBoot < 0.0 ? 0.0 : (1.0 - on) * smoothstep(0.01, 0.0, abs(uv.y - 0.5)) * 2.0;

    col = col * scan * mask * flicker * vignette * open + line;
    gl_FragColor = vec4(col + vec3(0.07, 0.066, 0.06) * vignette, 1.0);
  }
`;

function Crt({ ready, channel }: { ready: boolean; channel: number }) {
  const material = useRef<THREE.ShaderMaterial>(null);
  const target = useMemo(() => new THREE.Color(), []);
  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uBoot: { value: -1 },
      uRes: { value: new THREE.Vector2(1, 1) },
      uMouse: { value: new THREE.Vector2(0.5, 0.5) },
      uColor: { value: new THREE.Color(moods.idle.color) },
      uStyle: { value: 0 },
      uSwitch: { value: TUNED },
      uHit: { value: HIT_LIFE },
      uPower: { value: 0 },
    }),
    [],
  );

  const boot = useRef(-1);
  const reduced = useMemo(() => matchMedia("(prefers-reduced-motion: reduce)").matches, []);

  useFrame(({ clock, pointer, size }, dt) => {
    const u = material.current?.uniforms;
    if (!u) return;
    u.uTime.value = clock.elapsedTime;
    // capped step: one slow frame (shader compile, tab switch) must not skip the power-on
    if (ready) boot.current = Math.max(0, boot.current) + Math.min(dt, 1 / 30);
    u.uBoot.value = boot.current;
    u.uRes.value.set(size.width, size.height);
    u.uMouse.value.lerp(new THREE.Vector2(pointer.x * 0.5 + 0.5, pointer.y * 0.5 + 0.5), 0.03);
    u.uColor.value.lerp(target.set(moods[mood.current].color), 0.05);

    if (u.uStyle.value !== channel) {
      u.uStyle.value = channel;
      uSwitch.value = reduced ? TUNED : 0;
    }
    uSwitch.value += Math.min(dt, 1 / 30);
    updateLevels(dt); // here because the page is drawn, and subscribed, before the mark
    u.uHit.value = levels.hit;
    u.uPower.value = reduced ? 0 : levels.power;
    u.uSwitch.value = uSwitch.value; // r3f copies the uniforms: sharing the object is not enough
  });

  return (
    <mesh renderOrder={-1} frustumCulled={false}>
      <planeGeometry args={[2, 2]} />
      <shaderMaterial
        ref={material}
        uniforms={uniforms}
        vertexShader="varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.999, 1.0); }"
        fragmentShader={crtFragment}
        depthTest={false}
        depthWrite={false}
      />
    </mesh>
  );
}

// every vertex of the DM becomes a particle: each one leaves at its own moment, swirls around
// the mark's vertical axis and drifts out, so the logo crumbles and later reassembles
const dustVertex = /* glsl */ `
  attribute vec3 aFrom;
  uniform float uMorph;
  uniform float uScatter;
  uniform float uTime;
  uniform float uDpr;
  uniform vec3 uCenter;
  varying float vAlpha;

  float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }

  void main() {
    float r = hash(position);
    vec3 dir = normalize(vec3(hash(position + 1.7), hash(position + 4.1), hash(position + 7.3)) - 0.5 + 1e-4);
    float s = smoothstep(r * 0.5, r * 0.5 + 0.5, uScatter);

    // most grains stay on the mark so the DM still reads as a dust sculpture; only a few (r^5) fly off
    // a new mark: each grain flies over from its place on the old one, at its own moment
    float m = smoothstep(r * 0.4, r * 0.4 + 0.6, uMorph);
    vec3 p = mix(aFrom, position, m) + dir * sin(m * 3.1416) * 160.0 - uCenter;
    float a = s * r * 0.35 + sin(uTime * 0.6 + r * 6.28) * 0.03 * s;
    p.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * p.xz;
    float far = r * r * r * r * r;
    p += dir * s * (8.0 + far * 1100.0);
    p += dir * s * sin(uTime * 1.3 + r * 40.0) * 6.0; // keep shimmering while scattered
    p.y -= s * far * 420.0; // svg y points down, so this floats the stray dust upward
    p += uCenter;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    // every vertex as a grain is too dense: keep about half
    float keep = step(hash(position + 9.1), 0.5);
    gl_PointSize = keep * (1.2 + r * 2.2) * uDpr * (6.0 / -mv.z);
    vAlpha = smoothstep(0.0, 0.15, uScatter) * (0.45 + 0.55 * r);
  }
`;

const dustFragment = /* glsl */ `
  uniform vec3 uColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    gl_FragColor = vec4(uColor, vAlpha * smoothstep(0.5, 0.1, d));
  }
`;

// hover turns the chrome into terminal ASCII: the screen is cut into character cells, each picks
// a glyph by how bright the lit chrome is there, and the gaps between strokes let the CRT through
const GLYPHS = " .:-=+*#%@";

function glyphAtlas() {
  const canvas = document.createElement("canvas");
  canvas.width = GLYPHS.length * 32;
  canvas.height = 48;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.font = "bold 40px monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  [...GLYPHS].forEach((c, i) => ctx.fillText(c, i * 32 + 16, 26));
  const texture = new THREE.CanvasTexture(canvas);
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}

// module-level: Scene only ever loads in the browser, there is one logo, and these change every frame
const ascii = {
  uGlyphs: { value: glyphAtlas() },
  uAscii: { value: 0 },
  uTime: { value: 0 },
  uDpr: { value: 1 },
  uStyle: { value: 0 },
  uSwitch,
};

const styleChunk = /* glsl */ `
  float lit = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
  if (uStyle == 1) gl_FragColor.rgb = thermal(0.2 + lit * 0.85);
  if (uStyle == 3) {
    vec2 p = mat2(0.7071, -0.7071, 0.7071, 0.7071) * gl_FragCoord.xy / (5.0 * uDpr);
    float ink = 1.0 - smoothstep(-0.08, 0.08, length(fract(p) - 0.5) - 0.72 * (1.0 - lit * 0.95));
    gl_FragColor.rgb = mix(vec3(0.914, 0.894, 0.855), vec3(0.07, 0.066, 0.06), ink);
  }
  // 1 where the surface faces the camera, 0 on the silhouette
  float facing = abs(dot(normalize(normal), normalize(vViewPosition)));
  if (uStyle == 4) {
    // outline, contour lines following the reflections, and hatching in the shadows
    float level = lit * 3.0;
    float contour = 1.0 - smoothstep(0.0, 1.5, abs(fract(level - 0.5) - 0.5) / max(fwidth(level), 1e-4));
    float rim = 1.0 - smoothstep(0.2, 0.4, facing);
    float hatch = step(mod(gl_FragCoord.x + gl_FragCoord.y, 7.0 * uDpr), uDpr) * (1.0 - smoothstep(0.1, 0.3, lit));
    gl_FragColor.rgb = mix(vec3(0.07, 0.22, 0.54), vec3(0.93, 0.96, 1.0), clamp(max(max(contour * 0.55, rim), hatch * 0.45), 0.0, 1.0));
  }
  if (uStyle == 5) gl_FragColor.rgb = handheld(lit * 1.1 - 0.05, gl_FragCoord.xy / (4.0 * uDpr));
  if (uStyle == 6) gl_FragColor.rgb = spectrum(facing * 0.9 + lit * 0.5 + uTime * 0.08) * (0.45 + 0.55 * lit) + smoothstep(0.6, 1.0, lit) * 0.6;
  // characters take one flat ink: shaded like the solid, they turn the color of the page and vanish
  if (glyph && uStyle == 3) gl_FragColor.rgb = vec3(0.07, 0.066, 0.06);
  if (glyph && uStyle == 4) gl_FragColor.rgb = vec3(0.93, 0.96, 1.0);
  if (glyph && uStyle == 5) gl_FragColor.rgb = vec3(0.059, 0.22, 0.059);
  // changing channel: the same static as the page behind eats the mark, then lets it go
  if (asciiHash(floor(gl_FragCoord.xy / (3.0 * uDpr)) + floor(uTime * 30.0)) < 1.0 - smoothstep(0.2, 0.7, uSwitch))
    gl_FragColor.rgb = vec3(asciiHash(floor(gl_FragCoord.xy / (3.0 * uDpr)) - floor(uTime * 30.0)));
`;

const asciiChunk = /* glsl */ `
  bool glyph = false;
  if (uAscii > 0.001) {
    vec2 cellSize = vec2(7.0, 11.0) * uDpr;
    vec2 id = floor(gl_FragCoord.xy / cellSize);
    // cells flip over one by one in random order rather than all at once
    if (asciiHash(id) < uAscii) {
      vec2 local = fract(gl_FragCoord.xy / cellSize);
      float lum = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
      // chrome sits in a narrow mid-grey band: stretch it so the reflections use the whole ramp
      float tone = clamp((lum - 0.08) * 2.6, 0.0, 0.999);
      // dark ink on a light page: the shadows get the dense characters
      if (uStyle == 3 || uStyle == 5) tone = 0.999 - tone;
      float idx = floor(tone * ${GLYPHS.length}.0);
      // a few cells keep scrambling, like a terminal that never settles
      float tick = floor(uTime * 14.0);
      if (asciiHash(id + tick) < 0.07) idx = floor(asciiHash(id - tick) * ${GLYPHS.length}.0);
      float ink = texture2D(uGlyphs, vec2((idx + local.x) / ${GLYPHS.length}.0, local.y)).r;
      if (ink < 0.4) discard;
      glyph = true;
      gl_FragColor = linearToOutputTexel(vec4(diffuseColor.rgb * (0.6 + lum), diffuseColor.a));
    }
  }
`;

function injectAscii(shader: THREE.WebGLProgramParametersWithUniforms) {
  Object.assign(shader.uniforms, ascii);
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", `#include <common>\nuniform float uTime;\nuniform float uSwitch;\n${tear}`)
    .replace(
      "#include <project_vertex>",
      `#include <project_vertex>
      gl_Position.x -= 2.0 * gl_Position.w * tear(gl_Position.y / gl_Position.w * 0.5 + 0.5, uTime, uSwitch);`,
    );
  shader.fragmentShader = shader.fragmentShader
    .replace(
      "#include <common>",
      `#include <common>
      uniform sampler2D uGlyphs;
      uniform float uAscii;
      uniform float uTime;
      uniform float uDpr;
      uniform int uStyle;
      uniform float uSwitch;
      ${thermalRamp}
      ${handheld}
      ${spectrum}
      float asciiHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`,
    )
    .replace("#include <dithering_fragment>", `#include <dithering_fragment>\n${asciiChunk}\n${styleChunk}`);
}

// what the 3D needs per channel besides its shader style; no color = the mood's own
const LOOKS: { color?: string; ascii?: boolean; dust?: string; light?: boolean }[] = [
  {},
  { dust: "#ff8a3b" },
  { color: "#5dff8f", ascii: true, dust: "#5dff8f" },
  { dust: "#12110f", light: true },
  { dust: "#eef4ff" },
  { dust: "#0f380f", light: true },
  {},
];

// svg markup of the visitor's name, "" for the DM
type SceneProps = { ready: boolean; onLoaded: () => void; channel: number; name: string; playing: boolean };

// world size of the mark: the DM fills the height (and is 3.2 wide), long names stop at the width
const unitOf = (dm: DM) => Math.min(4.8 / dm.width, 1.22 / dm.height);

// where each grain of `to` starts from on `from`, in the units of `to`
function startsOn(from: DM, to: DM) {
  const source = from.geometry.attributes.position;
  const starts = new Float32Array(to.geometry.attributes.position.count * 3);
  const ratio = unitOf(from) / unitOf(to);
  const v = new THREE.Vector3();
  for (let i = 0; i < starts.length; i += 3) {
    v.fromBufferAttribute(source, Math.floor((i / starts.length) * source.count));
    v.sub(from.center).multiplyScalar(ratio).add(to.center).toArray(starts, i);
  }
  return new THREE.BufferAttribute(starts, 3);
}

function Logo({ ready, onLoaded, channel, name, playing }: SceneProps) {
  const svg = useLoader(SVGLoader, "/dm.svg");
  const group = useRef<THREE.Group>(null);
  const solid = useRef<THREE.Mesh>(null);
  const wire = useRef<THREE.Mesh>(null);
  const material = useRef<THREE.MeshPhysicalMaterial>(null);
  const wireMaterial = useRef<THREE.MeshBasicMaterial>(null);
  const dust = useRef<THREE.Points>(null);
  const dustMaterial = useRef<THREE.ShaderMaterial>(null);
  const hovered = useRef(false);
  const live = useRef({ tilt: 0.5, wobble: 0.15, zoom: 1, puff: 0, scatter: 0, wire: 0, ascii: 0, t: 0, beat: 0, sparkle: 0, morph: 1, lift: 0.2 });
  const target = useMemo(() => new THREE.Color(), []);

  const [dm, setDm] = useState<DM | null>(null);
  const [starts, setStarts] = useState<THREE.BufferAttribute | null>(null);
  // the mark crumbles while its replacement is being built, and is swapped once it is all dust
  const building = useRef(false);
  const next = useRef<DM | null>(null);
  const reduced = useMemo(() => matchMedia("(prefers-reduced-motion: reduce)").matches, []);

  useEffect(() => {
    building.current = true;
    const worker = new Worker(new URL("./dm.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e) => {
      next.current = unpackDM(e.data);
      worker.terminate();
    };
    worker.onerror = () => (building.current = false);
    const { paths } = name ? new SVGLoader().parse(name) : svg;
    worker.postMessage(paths.flatMap((p) => p.toShapes()).map((s) => s.toJSON()));
    return () => {
      worker.terminate();
      next.current = null;
    };
  }, [svg, name]);

  useEffect(() => () => dm?.geometry.dispose(), [dm]);

  // compile the (heavy) chrome shader before saying go, or its first frame freezes the intro.
  // Mobile GPUs (iOS especially) only really link on the first draw, so also wait for a few
  // rendered frames: the stall then lands under the boot line, not on the power-on
  const { gl, scene, camera } = useThree();
  const warmup = useRef(-1); // frames drawn since compile, -1 = not compiled yet
  useEffect(() => {
    const start = () => (warmup.current = 0);
    if (dm) gl.compileAsync(scene, camera).then(start, start);
  }, [dm, gl, scene, camera]);

  // the particles reuse the mesh's own vertex buffer: no extra memory
  const particles = useMemo(() => {
    if (!dm) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", dm.geometry.attributes.position);
    geometry.setAttribute("aFrom", starts ?? dm.geometry.attributes.position);
    const uniforms = {
      uMorph: { value: 1 },
      uScatter: { value: 0 },
      uTime: { value: 0 },
      uDpr: { value: 1 },
      uCenter: { value: dm.center },
      uColor: { value: new THREE.Color(moods.creativity.color) },
    };
    return { geometry, uniforms };
  }, [dm, starts]);
  useEffect(() => () => particles?.geometry.dispose(), [particles]);

  useFrame(({ pointer, viewport, clock, scene }, frameDt) => {
    if (warmup.current >= 0 && ++warmup.current === 3) onLoaded();
    // capped like the CRT: one slow frame must not snap the grow-in to full size
    const dt = Math.min(frameDt, 1 / 30);
    const m = moods[mood.current];
    const l = live.current;
    if (next.current && (!dm || reduced || l.scatter > 0.9)) {
      if (dm && !reduced) {
        setStarts(startsOn(dm, next.current));
        l.morph = 0;
      }
      setDm(next.current);
      next.current = null;
      building.current = false;
    } else l.morph = Math.min(1, l.morph + dt / 1.6);
    const crumbling = !!dm && !reduced && (building.current || l.morph < 0.75);
    const look = LOOKS[channel];
    const ease = (from: number, to: number, speed = 3) => THREE.MathUtils.damp(from, to, speed, dt);
    l.tilt = ease(l.tilt, m.tilt, 4);
    l.wobble = ease(l.wobble, m.wobble);
    l.zoom = ease(l.zoom, m.zoom);
    l.puff = ease(l.puff, m.puff, 5);
    l.ascii = ease(l.ascii, hovered.current !== !!look.ascii ? 1 : 0, 5);
    // breaking apart is slow and dreamy, coming back together a little quicker
    if (crumbling) l.scatter = ease(l.scatter, 1, 3);
    else l.scatter = ease(l.scatter, m.scatter, m.scatter > l.scatter ? 1.2 : 2);
    l.wire = ease(l.wire, m.wire, 4);
    l.t += dt;
    // kicks inflate the mark, highs lift dust off it
    const { bass, treble } = levels;
    l.beat = ease(l.beat, bass, bass > l.beat ? 30 : 8);
    l.sparkle = ease(l.sparkle, treble * 0.35, 20);

    for (const mesh of [solid.current, wire.current]) {
      if (!mesh?.morphTargetInfluences?.length) continue;
      mesh.morphTargetInfluences[MORPH.puff] = Math.max(l.puff, l.beat * 0.8);
    }
    // the solid dissolves as the first particles leave
    const solidness = 1 - THREE.MathUtils.smoothstep(l.scatter, 0, 0.35);
    if (material.current && solid.current) {
      material.current.color.lerp(target.set(look.color ?? m.color), 0.06);
      material.current.opacity = (1 - l.wire * 0.75) * solidness;
      solid.current.visible = solidness > 0.01;
      ascii.uAscii.value = l.ascii;
      ascii.uTime.value = clock.elapsedTime;
      ascii.uDpr.value = viewport.dpr;
      ascii.uStyle.value = channel;
    }
    if (dustMaterial.current && dust.current) {
      const u = dustMaterial.current.uniforms;
      const scatter = Math.max(l.scatter, l.sparkle * 0.4);
      u.uScatter.value = scatter;
      u.uMorph.value = l.morph;
      u.uTime.value = clock.elapsedTime;
      u.uDpr.value = viewport.dpr;
      u.uColor.value.set(look.dust ?? moods.creativity.color);
      // light added to a light page stays invisible
      dustMaterial.current.blending = look.light ? THREE.NormalBlending : THREE.AdditiveBlending;
      dust.current.visible = scatter > 0.005;
    }
    if (wireMaterial.current) {
      wireMaterial.current.opacity = l.wire * 0.6;
      wireMaterial.current.color.set(look.dust ?? moods.details.color);
      wire.current!.visible = l.wire > 0.01;
    }

    // the studio lights swing around the mark, and lean with the pointer: highlights slide on the chrome
    scene.environmentRotation.y = THREE.MathUtils.damp(scene.environmentRotation.y, Math.sin(l.t * 0.35) * 0.5 + pointer.x * 0.6, 3, dt);
    scene.environmentRotation.x = THREE.MathUtils.damp(scene.environmentRotation.x, Math.cos(l.t * 0.27) * 0.25 - pointer.y * 0.3, 3, dt);

    const g = group.current;
    if (!g || !dm) return;
    const width = dm.width * unitOf(dm);
    const fit = Math.min(1, viewport.width / (width * 1.3));
    // stays hidden until the page says go, then grows in
    // zooming in (details) must still fit the screen width
    const zoomed = Math.min(fit * l.zoom, (viewport.width * 0.92) / width);
    const size = zoomed * (1 + l.beat * 0.06);
    g.scale.setScalar(THREE.MathUtils.damp(g.scale.x, ready ? size : 0.001, 4, dt));
    g.rotation.y = THREE.MathUtils.damp(g.rotation.y, pointer.x * l.tilt + Math.sin(l.t * 1.3) * l.wobble, 4, dt);
    g.rotation.x = THREE.MathUtils.damp(g.rotation.x, -pointer.y * l.tilt * 0.6 + Math.cos(l.t * 1.1) * l.wobble * 0.5, 4, dt);
    g.rotation.z = Math.sin(l.t * 0.9) * l.wobble * 0.15;
    // the bio sits bottom-left: lift the mark clear of it (much more on portrait screens, until music hides it)
    l.lift = ease(l.lift, viewport.aspect < 1 && !playing ? 0.2 : 0.07);
    g.position.y = viewport.height * l.lift + Math.sin(l.t * 0.8) * 0.06;
  });

  if (!dm || !particles) return null;
  const unit = unitOf(dm);
  // svg y points down: flip it, and pivot around the center of the extruded box
  const meshProps = {
    geometry: dm.geometry,
    // r3f sets geometry after construction, so three never sizes morphTargetInfluences on its own
    onUpdate: (self: THREE.Mesh) => self.updateMorphTargets(),
    scale: [unit, -unit, unit] as const,
    position: [-dm.center.x * unit, dm.center.y * unit, -dm.center.z * unit] as const,
  };

  return (
    <group ref={group} scale={0.001}>
      <mesh
        ref={solid}
        {...meshProps}
        onPointerOver={(e) => e.pointerType === "mouse" && (hovered.current = true)}
        onPointerOut={(e) => e.pointerType === "mouse" && (hovered.current = false)}
        // touch has no hover: a tap on the mark toggles it, a tap anywhere else turns it off
        onPointerDown={(e) => e.pointerType !== "mouse" && (hovered.current = !hovered.current)}
        onPointerMissed={() => (hovered.current = false)}
      >
        <meshPhysicalMaterial
          ref={material}
          onBeforeCompile={injectAscii}
          color={moods.idle.color}
          metalness={1}
          roughness={0.07}
          clearcoat={1}
          clearcoatRoughness={0.05}
          iridescence={0.4}
          iridescenceIOR={1.5}
          transparent
        />
      </mesh>
      <mesh ref={wire} {...meshProps} visible={false}>
        <meshBasicMaterial ref={wireMaterial} wireframe transparent opacity={0} />
      </mesh>
      <points ref={dust} geometry={particles.geometry} scale={meshProps.scale} position={meshProps.position} visible={false}>
        <shaderMaterial
          ref={dustMaterial}
          uniforms={particles.uniforms}
          vertexShader={dustVertex}
          fragmentShader={dustFragment}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
        />
      </points>
    </group>
  );
}

// the page decides when to go (`ready`); the scene only reports when the geometry has landed
export default function Scene({ ready, onLoaded, channel, name, playing }: SceneProps) {
  // phones have 3x screens and weak GPUs: 1.5x max, and drop to 1x if frames start slipping
  const [dpr, setDpr] = useState(1.5);

  return (
    <Canvas
      className="pointer-events-none"
      camera={{ position: [0, 0, 6], fov: 35 }}
      dpr={[1, dpr]}
      // reading shader logs forces a blocking wait on every compile; only worth it while developing
      onCreated={({ gl }) => {
        gl.debug.checkShaderErrors = process.env.NODE_ENV !== "production";
      }}
      gl={{ antialias: true }}
      eventSource={document.body}
      eventPrefix="client"
    >
      <PerformanceMonitor onDecline={() => setDpr(1)} />
      <Crt ready={ready} channel={channel} />
      <Suspense fallback={null}>
        <Logo ready={ready} onLoaded={onLoaded} channel={channel} name={name} playing={playing} />
      </Suspense>
      {/* chrome needs something to reflect: a studio built from light panels, no HDR download */}
      <Environment resolution={512}>
        {/* dim walls instead of a black void: the shadows of the chrome keep their shape */}
        <color attach="background" args={["#3c3d42"]} />
        <Lightformer form="rect" intensity={5} position={[0, 4, 3]} scale={[10, 1.5, 1]} />
        <Lightformer form="rect" intensity={3} position={[0, -4, 2]} scale={[10, 0.6, 1]} />
        <Lightformer form="rect" intensity={2.5} color="#ff8a5b" position={[-5, 0, 1]} rotation-y={Math.PI / 2} scale={[6, 3, 1]} />
        <Lightformer form="rect" intensity={2.5} color="#7dd3c8" position={[5, -1, 1]} rotation-y={-Math.PI / 2} scale={[6, 3, 1]} />
        <Lightformer form="ring" intensity={3} position={[0, 0, -5]} scale={4} />
        {/* seen from the front, the walls mirror what is behind the mark: without these they sink into the page */}
        <Lightformer form="rect" intensity={1.6} color="#ffb48f" position={[-4, 0, -4]} scale={[2, 8, 1]} target={[0, 0, 0]} />
        <Lightformer form="rect" intensity={1.6} color="#a9e6dc" position={[4, 0, -4]} scale={[2, 8, 1]} target={[0, 0, 0]} />
        {/* behind the camera, so the faces have something to mirror: a soft window and two thin tubes */}
        <Lightformer form="rect" intensity={0.8} position={[-2.5, 2, 6]} scale={[4, 2, 1]} target={[0, 0, 0]} />
        <Lightformer form="rect" intensity={4} position={[2.5, 0.8, 6]} scale={[5, 0.25, 1]} target={[0, 0, 0]} />
        <Lightformer form="rect" intensity={3} color="#ffc9a8" position={[0.5, -2.2, 6]} scale={[6, 0.2, 1]} target={[0, 0, 0]} />
      </Environment>
    </Canvas>
  );
}
