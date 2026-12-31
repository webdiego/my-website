import { existsSync, readdirSync } from "node:fs";
import { join, parse } from "node:path";

export type Track = { title: string; src: string };

// every mp3 or m4a in public/music, in alphabetical order, titled after its file. Read at build time:
// adding a track is dropping a file and deploying. An empty folder hides the player
export function readTracks(): Track[] {
  const folder = join(process.cwd(), "public/music");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((file) => /^[^.].*\.(mp3|m4a)$/i.test(file))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((file) => ({ title: parse(file).name, src: `/music/${encodeURIComponent(file)}` }));
}
