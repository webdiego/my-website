// shared between the player (DOM) and the 3D scene
export const HIT_LIFE = 0.5; // seconds the ring of a kick takes to die out: about a beat

let ctx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let bins = new Uint8Array(0);

/** bass and treble are 0..1, 0 when nothing plays; hit is the seconds since the last kick. */
export const levels = { bass: 0, treble: 0, hit: HIT_LIFE, power: 0 };

// call from a click: browsers only start an AudioContext on a user gesture
export function listen(audio: HTMLAudioElement) {
  ctx = new AudioContext();
  analyser = ctx.createAnalyser();
  analyser.fftSize = 1024; // ~43 Hz per bin
  analyser.smoothingTimeConstant = 0.3; // more would smear the kicks together
  // the default range tops out at -30 dB, where mastered music sits all the time
  analyser.maxDecibels = -10;
  analyser.minDecibels = -80;
  bins = new Uint8Array(analyser.frequencyBinCount);
  ctx.createMediaElementSource(audio).connect(analyser).connect(ctx.destination);
  return ctx;
}

function average(from: number, to: number) {
  let sum = 0;
  for (let i = from; i < to; i++) sum += bins[i];
  return sum / (to - from) / 255;
}

// where a band sits between its own recent low and high: a dense master and a sparse one both move 0..1
function band() {
  let low = 0;
  let high = 0;
  return (value: number, dt: number) => {
    low = value < low ? value : low + (value - low) * Math.min(1, dt * 0.25);
    high = value > high ? value : high + (value - high) * Math.min(1, dt * 0.25);
    // under 0.1 of swing it is a held note or silence, not a rhythm
    return Math.max(0, (value - low) / Math.max(high - low, 0.1));
  };
}
const bass = band();
const treble = band();
let armed = true;

// once per frame, before anything reads the levels
export function updateLevels(dt: number) {
  if (!analyser) return;
  analyser.getByteFrequencyData(bins);
  const thump = average(1, 4); // ~45-170 Hz
  const swing = bass(thump, dt);
  levels.bass = thump * swing;
  levels.treble = treble(average(120, 350), dt); // ~5-15 kHz
  levels.hit += dt;
  // a kick is the bass back near its recent peak, however loud the passage: a lower bar lets bass notes
  // through (0.6 / 0.4 got half of a real track wrong). It must fall back before the next one counts.
  // Offbeats closer than 0.3s are left out: their rings would cut each other short
  if (armed && swing > 0.9 && thump > 0.2 && levels.hit > 0.3) {
    armed = false;
    levels.hit = 0;
    levels.power = thump;
  } else if (swing < 0.6) armed = true;
}

/** Loudness along a whole track, 0..1, in `bars` values: the drawing in the player. */
export async function readPeaks(src: string, bars: number) {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`${src}: ${response.status}`);
  // decoding resamples to the context's rate: the lowest one keeps a 10 minute track under 40 MB
  const track = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(await response.arrayBuffer());
  const samples = track.getChannelData(0);
  const size = samples.length / bars;
  const loudness = Array.from({ length: bars }, (_, bar) => {
    const part = samples.subarray(Math.floor(bar * size), Math.floor((bar + 1) * size));
    return Math.sqrt(part.reduce((sum, s) => sum + s * s, 0) / Math.max(1, part.length));
  });
  const max = Math.max(...loudness) || 1;
  return loudness.map((l) => l / max);
}
