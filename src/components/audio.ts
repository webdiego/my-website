// shared between the play button (DOM) and the 3D scene, which reads the levels every frame
let analyser: AnalyserNode | null = null;
let bins = new Uint8Array(0);
const levels = { bass: 0, treble: 0 };

// call from a click: browsers only start an AudioContext on a user gesture
export function listen(audio: HTMLAudioElement) {
  const ctx = new AudioContext();
  analyser = ctx.createAnalyser();
  analyser.fftSize = 512; // ~86 Hz per bin
  analyser.smoothingTimeConstant = 0.6;
  bins = new Uint8Array(analyser.frequencyBinCount);
  ctx.createMediaElementSource(audio).connect(analyser).connect(ctx.destination);
  return ctx;
}

function average(from: number, to: number) {
  let sum = 0;
  for (let i = from; i < to; i++) sum += bins[i];
  return sum / (to - from) / 255;
}

// 0..1 each, 0 when nothing plays
export function readLevels() {
  if (!analyser) return levels;
  analyser.getByteFrequencyData(bins);
  // mastered music never leaves the upper half of the bass range: keep only the kicks
  levels.bass = Math.max(0, (average(0, 3) - 0.55) / 0.45);
  levels.treble = average(40, 160);
  return levels;
}
