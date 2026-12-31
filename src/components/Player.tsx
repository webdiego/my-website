"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, SkipForward } from "lucide-react";
import type { Track } from "@/data/tracks";
import { listen, readPeaks } from "./audio";

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const BARS = 160;
const FLAT = Array<number>(BARS).fill(0); // a thin line until the waveform has been read

// hairlines, one pixel wide at any size; squared, because mastered music is loud nearly everywhere
function Bars({ peaks, className, style }: { peaks: number[]; className?: string; style?: React.CSSProperties }) {
  const lines = useMemo(() => peaks.map((p, i) => `M${i + 0.5} ${50 - Math.max(2, p * p * 50)}V${50 + Math.max(2, p * p * 50)}`).join(""), [peaks]);
  return (
    <svg viewBox={`0 0 ${peaks.length} 100`} preserveAspectRatio="none" className={`absolute inset-0 h-full w-full ${className ?? ""}`} style={style} aria-hidden>
      <path d={lines} stroke="currentColor" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

type PlayerProps = { tracks: Track[]; playing: boolean; onPlaying: (playing: boolean) => void; buttonClass: string };

export function Player({ tracks, playing, onPlaying, buttonClass }: PlayerProps) {
  const audio = useRef<HTMLAudioElement>(null);
  const context = useRef<AudioContext>(undefined);
  const [index, setIndex] = useState(0);
  const [time, setTime] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [waves, setWaves] = useState<Record<string, number[]>>({});
  const { title, src } = tracks[index];
  const peaks = waves[src] ?? FLAT;
  useEffect(() => () => void context.current?.close(), []);

  // only once it plays: a visitor who never presses play downloads nothing
  const missing = playing && !waves[src];
  useEffect(() => {
    if (!missing) return;
    // without its drawing the bar still seeks: keep the thin line
    readPeaks(src, BARS)
      .catch(() => FLAT)
      .then((p) => setWaves((w) => ({ ...w, [src]: p })));
  }, [missing, src]);

  const play = () => {
    const a = audio.current!;
    context.current ??= listen(a);
    void context.current.resume();
    a.play().catch(() => onPlaying(false));
  };
  // set by hand rather than by a render: the new track must start within the click that asked for it
  const next = () => {
    const i = (index + 1) % tracks.length;
    setIndex(i);
    setTime(0);
    setSeconds(0);
    audio.current!.src = tracks[i].src;
    play();
  };
  const seek = (to: number) => {
    setTime(to);
    audio.current!.currentTime = to;
  };
  const Icon = playing ? Pause : Play;
  return (
    <>
      <audio
        ref={audio}
        src={tracks[0].src}
        preload="none"
        onPlay={() => onPlaying(true)}
        onPause={() => onPlaying(false)}
        onEnded={next}
        onLoadedMetadata={(e) => setSeconds(e.currentTarget.duration)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
      />
      <div className="flex items-center md:-mr-2 md:pointer-coarse:-mr-3.5 md:pointer-coarse:mt-3" role="group" aria-label="Music">
        <span className="mr-1 max-[359px]:hidden">Music</span>
        <button
          type="button"
          aria-label={`${playing ? "Pause" : "Play"} ${title}`}
          onClick={() => (playing ? audio.current!.pause() : play())}
          className={buttonClass}
        >
          <Icon className="h-4 w-4" aria-hidden />
        </button>
        {tracks.length > 1 && (
          <button type="button" aria-label="Next track" onClick={next} className={buttonClass}>
            <SkipForward className="h-4 w-4" aria-hidden />
          </button>
        )}
      </div>

      <div
        inert={!playing}
        className={`fixed inset-x-6 bottom-6 text-left transition-[opacity,translate] duration-700 md:inset-x-14 md:bottom-14 short:inset-x-6 short:bottom-6 ${playing ? "" : "translate-y-4 opacity-0"}`}
      >
        <div className="mb-3 flex justify-between gap-6">
          <p className="truncate text-bone" aria-live="polite">
            {playing && title}
          </p>
          <p className="shrink-0 tabular-nums" aria-hidden>
            {clock(time)} / {clock(seconds)}
          </p>
        </div>
        {/* the real control is a slider laid over the drawing: drag, touch and arrow keys come for free */}
        <div className="relative h-8 text-bone outline-offset-8 outline-bone has-focus-visible:outline-1">
          <Bars peaks={peaks} className="opacity-30" />
          <Bars peaks={peaks} style={{ clipPath: `inset(0 ${seconds ? 100 - (time / seconds) * 100 : 100}% 0 0)` }} />
          <input
            type="range"
            aria-label="Position in the track"
            aria-valuetext={`${clock(time)} of ${clock(seconds)}`}
            min={0}
            max={Math.floor(seconds)}
            value={Math.floor(time)}
            onChange={(e) => seek(Number(e.target.value))}
            className="absolute inset-x-0 -inset-y-2 m-0 h-12 w-full cursor-pointer touch-none opacity-0"
          />
        </div>
      </div>
    </>
  );
}
