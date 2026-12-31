// yarn music: run after adding tracks to public/music, needs ffmpeg.
// Rewrites each file with a single index up front (same audio, not re-encoded): downloaded tracks often
// come in fragments, and the browser asks for every one of them before it plays.
// Also draws the waveforms, so visitors need not download a whole track to see its shape
import { execFileSync } from "node:child_process";
import { readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";

const FOLDER = "public/music";
const BARS = 160;
const RATE = 8000;
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { maxBuffer: 2 ** 30 });

function waveform(path) {
  const raw = ffmpeg("-i", path, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-");
  const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length - (raw.length % 4)));
  const size = samples.length / BARS;
  const loudness = Array.from({ length: BARS }, (_, bar) => {
    const part = samples.subarray(Math.floor(bar * size), Math.floor((bar + 1) * size));
    return Math.sqrt(part.reduce((sum, s) => sum + s * s, 0) / Math.max(1, part.length));
  });
  const max = Math.max(...loudness) || 1;
  return loudness.map((l) => Number((l / max).toFixed(2)));
}

const waves = {};
for (const file of readdirSync(FOLDER).filter((f) => /^[^.].*\.(mp3|m4a)$/i.test(f)).sort()) {
  const path = `${FOLDER}/${file}`;
  if (/\.m4a$/i.test(file)) {
    const whole = `${FOLDER}/.whole.m4a`;
    try {
      ffmpeg("-i", path, "-map", "0:a", "-c", "copy", "-movflags", "+faststart", whole);
      renameSync(whole, path);
    } finally {
      rmSync(whole, { force: true });
    }
  }
  // NFC: macOS and Linux may spell an accented file name differently
  waves[file.normalize()] = waveform(path);
  console.log(file);
}
writeFileSync("src/data/waves.json", `${JSON.stringify(waves).replaceAll("],", "],\n")}\n`);
