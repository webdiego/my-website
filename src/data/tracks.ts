import { existsSync, readdirSync } from "node:fs";
import { join, parse } from "node:path";
import waves from "./waves.json";

// peaks: loudness along the track, 0..1, written by `yarn music`; without it the bar is a thin line
export type Track = { title: string; src: string; peaks?: number[] };

// every mp3 or m4a in public/music, in alphabetical order, titled after its file. Read at build time:
// adding a track is dropping a file, running `yarn music` and deploying. An empty folder hides the player
export function readTracks(): Track[] {
  const folder = join(process.cwd(), "public/music");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((file) => /^[^.].*\.(mp3|m4a)$/i.test(file))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((file) => ({
      title: parse(file).name,
      src: `/music/${encodeURIComponent(file)}`,
      peaks: (waves as Record<string, number[]>)[file.normalize()],
    }));
}
