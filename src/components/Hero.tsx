"use client";
import { Component, memo, useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, CornerDownRight, X } from "lucide-react";
import dynamic from "next/dynamic";
import { contacts } from "@/data/contacts";
import type { Track } from "@/data/tracks";
import { channels } from "./channels";
import { lettering, MAX_NAME } from "./lettering";
import { mood, type Mood } from "./mood";
import { Player } from "./Player";

// WebGL is client-only; rendering it on the server causes hydration mismatches
// memo: the hovered word lives in Hero state, and that must not re-render the 3D tree
const Scene = memo(dynamic(() => import("./Scene"), { ssr: false }));

// no WebGL (old browser, blocked GPU) makes the canvas throw: keep the page, lose only the 3D
class SceneBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

// own component so the twice-a-second fps update re-renders only this, never the 3D scene
function Readout() {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [fps, setFps] = useState(0);

  useEffect(() => {
    const resize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    resize();
    window.addEventListener("resize", resize);

    let frames = 0;
    let last = performance.now();
    let raf = 0;
    const loop = (now: number) => {
      frames++;
      if (now - last >= 500) {
        setFps(Math.round((frames * 1000) / (now - last)));
        frames = 0;
        last = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      window.removeEventListener("resize", resize);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <span className="ml-2 hidden align-top font-mono text-[11px] leading-tight text-mute md:inline-block short:hidden">
      {pad(size.w)} × {pad(size.h)}
      <br />
      <CornerDownRight className="inline h-[1em] w-[1em] align-[-0.1em]" aria-hidden /> {pad(fps, 3)} FPS
    </span>
  );
}

const pad = (n: number, len = 4) => String(n).padStart(len, "0");

const GLYPHS = "!<>-_\\/[]{}=+*^?#░▒▓";

// letters resolve left to right out of random glyphs
function useScramble(text: string) {
  const [out, setOut] = useState(text);
  const timer = useRef<ReturnType<typeof setInterval>>(undefined);
  const run = () => {
    clearInterval(timer.current);
    let frame = 0;
    timer.current = setInterval(() => {
      frame++;
      const done = Math.floor(frame / 2);
      setOut(
        text
          .split("")
          .map((c, i) => (i < done || c === " " ? c : GLYPHS[Math.floor(Math.random() * GLYPHS.length)]))
          .join(""),
      );
      if (done >= text.length) clearInterval(timer.current);
    }, 30);
  };
  useEffect(() => () => clearInterval(timer.current), []);
  return [out, run] as const;
}

// the real text reserves the width; glyphs are absolutely positioned on top, so they can never
// widen the word and push the line to wrap under the cursor
function Stable({ text, shown }: { text: string; shown: string }) {
  return (
    <span className="relative inline-block whitespace-nowrap" aria-hidden>
      <span className="invisible">{text}</span>
      <span className="absolute inset-0 overflow-hidden">{shown}</span>
    </span>
  );
}

// behaves like a toggle button: mouse hover previews it, a tap or Enter switches it on/off
function Word({
  id,
  current,
  onChange,
  onPress,
  children,
}: {
  id: Mood;
  current: Mood;
  onChange: (m: Mood) => void;
  onPress?: () => void;
  children: string;
}) {
  const active = current === id;
  const [text, scramble] = useScramble(children);
  const pointer = useRef("");
  useEffect(() => {
    if (active) scramble();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- replay only when switching on
  }, [active]);

  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={children}
      onPointerDown={(e) => (pointer.current = e.pointerType)}
      onPointerEnter={(e) => e.pointerType === "mouse" && onChange(id)}
      onPointerLeave={(e) => e.pointerType === "mouse" && active && onChange("idle")}
      onClick={() => {
        // a mouse click lands on a word that hover already switched on: leave it
        if (pointer.current !== "mouse") onChange(active ? "idle" : id);
        pointer.current = "";
        onPress?.();
      }}
      className="cursor-crosshair select-none touch-manipulation font-serif text-[1.12em] italic border-b border-dotted border-current leading-none transition-[color,scale] duration-300 active:scale-95"
      style={{ color: active ? `var(--color-${id})` : undefined }}
    >
      <Stable text={children} shown={text} />
      <sup className="ml-0.5 text-[0.5em] text-mute">°</sup>
    </button>
  );
}

const CLIENTS: { name: string; url?: string }[] = [
  { name: "Untamed", url: "https://www.weareuntamed.it/" },
  { name: "Independent clients" },
];
const EMAIL = "webdiegomassarini@gmail.com";
// URLSearchParams encodes spaces as "+", which mail apps show literally: build the query by hand
const MAIL_PARAMS = `subject=${encodeURIComponent("Hello Diego")}&body=${encodeURIComponent(
  "Hi Diego,\n\nI came across your website and I'd like to talk about...\n\n",
)}`;

function ScrambleIn({ text }: { text: string }) {
  const [shown, scramble] = useScramble(text);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- play once per mount, the key swaps the text
  useEffect(scramble, []);
  return <Stable text={text} shown={shown} />;
}

// cycles through CLIENTS with the same scramble as the hover; reduced motion keeps the first one
function Clients() {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setI((n) => (n + 1) % CLIENTS.length), 2800);
    return () => clearInterval(t);
  }, []);
  const { name, url } = CLIENTS[i];
  const shown = <ScrambleIn key={i} text={name} />;
  return (
    <>
      <span className="sr-only">{CLIENTS.map((c) => c.name).join(", ")}</span>
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={name}
          className="text-bone underline decoration-dotted underline-offset-4 hover:no-underline"
        >
          {shown}
        </a>
      ) : (
        <span className="text-bone">{shown}</span>
      )}
    </>
  );
}

// mailto does nothing without a configured mail app, so the address is also copied
function GetInTouch() {
  const [copied, setCopied] = useState(false);
  return (
    <a
      href={`mailto:${EMAIL}?${MAIL_PARAMS}`}
      onClick={() => {
        navigator.clipboard?.writeText(EMAIL).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }, () => {});
      }}
      className="text-bone underline decoration-dotted underline-offset-4 hover:no-underline"
    >
      <span aria-live="polite">{copied ? "Email copied" : "Get in touch"}</span>
    </a>
  );
}

function LinkPill({ name, label = name, url }: { name: string; label?: string; url: string }) {
  const [text, scramble] = useScramble(name);
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      onPointerEnter={scramble}
      onFocus={scramble}
      className="group flex select-none items-center justify-between gap-1 py-1 font-mono text-[11px] text-mute transition-all duration-300 active:text-bone md:gap-3 md:rounded-full md:border md:border-dashed md:border-bone/30 md:bg-ink/40 md:px-4 md:py-1.5 md:text-bone md:backdrop-blur-sm md:hover:-translate-x-1 md:hover:border-solid md:hover:border-bone md:hover:bg-bone md:hover:text-ink"
    >
      <Stable text={name} shown={text} />
      <ArrowUpRight
        className="h-3 w-3 shrink-0 md:h-3.5 md:w-3.5 transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
        aria-hidden
      />
    </a>
  );
}

// the visitor's own name, in chrome: stays in the browser, nothing is sent anywhere
function NameForm({ onName, onClose }: { onName: (svg: string) => void; onClose: () => void }) {
  const [status, setStatus] = useState("");
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const input = e.currentTarget.elements.namedItem("name") as HTMLInputElement;
        const name = input.value.trim();
        const svg = await lettering(name).catch(() => undefined);
        if (!svg) {
          setStatus(svg === undefined ? "Could not load the letters, try again" : "Latin or Cyrillic letters only");
          return input.focus();
        }
        setStatus(`${name}, in chrome`);
        input.blur(); // puts the phone keyboard away, it covers the show
        onName(svg);
      }}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
      className="mt-6 font-mono text-[11px] uppercase leading-relaxed tracking-wider text-mute"
    >
      <label htmlFor="name">Your turn: write your name</label>
      <div className="flex items-center gap-2">
        {/* 16px: anything smaller makes iOS zoom the page */}
        <input
          id="name"
          name="name"
          autoFocus
          required
          maxLength={MAX_NAME}
          autoComplete="given-name"
          spellCheck={false}
          enterKeyHint="go"
          aria-describedby="name-status"
          onChange={() => setStatus("")}
          className="w-44 border-b border-dotted border-current bg-transparent py-1 text-base uppercase text-bone outline-none focus-visible:border-solid focus-visible:border-bone"
        />
        <button type="submit" className={`${BUTTON} uppercase text-bone`}>
          Make it chrome
        </button>
        <button type="button" aria-label="Back to DM" onClick={onClose} className={BUTTON}>
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <p id="name-status" role="status" className="min-h-[1.625em]">
        {status}
      </p>
    </form>
  );
}

// left/right only: wheel, swipes and up/down belong to the page's own scrolling
function useZapping(zap: (step: number) => void) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return; // there the arrows move the caret
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key === "ArrowRight") zap(1);
      if (e.key === "ArrowLeft") zap(-1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [zap]);
}

const BUTTON = "cursor-pointer touch-manipulation p-2 transition-colors duration-300 hover:text-bone";
// 44px under a finger
const TAP = `${BUTTON} pointer-coarse:p-3.5`;

function ChannelSwitch({ channel, zap }: { channel: number; zap: (step: number) => void }) {
  return (
    <div className="-mr-2 flex items-center justify-end pointer-coarse:-mr-3.5" role="group" aria-label="Channels">
      <span className="mr-1 whitespace-nowrap text-bone" aria-live="polite">
        <span className="max-[389px]:hidden">CH </span>
        {pad(channel + 1, 2)} · {channels[channel]}
      </span>
      <button type="button" aria-label="Previous channel" onClick={() => zap(-1)} className={TAP}>
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </button>
      <button type="button" aria-label="Next channel" onClick={() => zap(1)} className={TAP}>
        <ChevronRight className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}

// position in the staggered entrance, read by .reveal in globals.css
const order = (i: number) => ({ "--i": i }) as CSSProperties;

// the boot line gets at least this long, even when the 3D is ready sooner
const MIN_INTRO_MS = 1200;
const MAX_INTRO_MS = 6000;

export default function Hero({ tracks }: { tracks: Track[] }) {
  const [ready, setReady] = useState(false);
  const [no3d, setNo3d] = useState(false);
  const [current, setCurrent] = useState<Mood>("idle");
  const changeMood = useCallback((m: Mood) => {
    mood.current = m;
    setCurrent(m);
  }, []);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const showName = useCallback(
    (svg: string) => {
      setName(svg);
      changeMood("idle"); // a pointer still resting on "creativity" would keep the name as dust
    },
    [changeMood],
  );
  // while music plays the words step aside: only the mark, the channels and the player stay
  const [playing, setPlaying] = useState(false);
  const onPlaying = useCallback(
    (on: boolean) => {
      setPlaying(on);
      if (on) changeMood("idle"); // the word that set the mood is about to disappear
    },
    [changeMood],
  );
  const aside = `transition-opacity duration-700 ${playing ? "opacity-0" : ""}`;
  const [channel, setChannel] = useState(0);
  const zap = useCallback((step: number) => setChannel((c) => (c + step + channels.length) % channels.length), []);
  useZapping(zap);
  const onSceneError = useCallback(() => {
    setNo3d(true);
    setReady(true);
  }, []);
  const onLoaded = useCallback(() => {
    setTimeout(() => setReady(true), Math.max(0, MIN_INTRO_MS - performance.now()));
  }, []);
  // never trap the content behind the intro: no WebGL, a failed worker or a very slow phone
  // still get the page; the 3D mark grows in whenever it does arrive
  useEffect(() => {
    const fallback = setTimeout(() => setReady(true), MAX_INTRO_MS);
    return () => clearTimeout(fallback);
  }, []);

  return (
    <main className="relative flex min-h-svh flex-col justify-between p-6 text-bone md:p-14 short:p-6" data-ready={ready} data-channel={channel}>
      <div className="fixed inset-0 z-0 bg-ink">
        <SceneBoundary onError={onSceneError}>
          <Scene ready={ready} onLoaded={onLoaded} channel={channel} name={name} playing={playing} />
        </SceneBoundary>
      </div>
      {/* loading: a single CRT line; without WebGL the flat initials stand in for the 3D mark */}
      <div className="boot-line" aria-hidden />
      {no3d && <div className="dm-flat" role="img" aria-label="DM" />}

      <header className="relative z-10">
        {/* eslint-disable-next-line @next/next/no-img-element -- tiny static mark, inverted via CSS */}
        <img src="/dm.svg" alt="DM, Diego Massarini" className="logo reveal absolute left-0 top-0 h-6 w-auto md:h-8" style={order(0)} />
        <div className="reveal text-right font-mono text-[11px] uppercase leading-relaxed tracking-wider text-mute" style={order(0)}>
          <p className={aside} aria-hidden={playing}>
            Diego Massarini
            <span className="max-md:hidden">
              <br />
              Developer, mostly frontend
            </span>
          </p>
          {/* on phones music sits left and channels right, so a thumb cannot hit one for the other */}
          <div className="flex flex-row-reverse items-center justify-between max-md:mt-2 md:flex-col md:items-end">
            <ChannelSwitch channel={channel} zap={zap} />
            {tracks.length > 0 && <Player tracks={tracks} playing={playing} onPlaying={onPlaying} buttonClass={TAP} />}
          </div>
        </div>
      </header>

      <div inert={playing} className={`relative z-10 flex flex-col gap-6 md:flex-row md:items-end md:justify-between ${aside}`}>
        <div className="max-w-xl">
          <p className="reveal text-3xl leading-tight max-[359px]:text-2xl md:text-4xl short:text-xl" style={order(1)}>
            I&apos;m a developer driven by{" "}
            <span className="whitespace-nowrap">
              <Word id="curiosity" current={current} onChange={changeMood}>
              curiosity
            </Word>,
            </span>{" "}
            <Word id="creativity" current={current} onChange={changeMood} onPress={no3d ? undefined : () => setNaming(true)}>
              creativity
            </Word> and a picky eye for{" "}
            <Word id="details" current={current} onChange={changeMood}>
              details
            </Word>
            <Readout />
          </p>
          {naming ? (
            <NameForm
              onName={showName}
              onClose={() => {
                setNaming(false);
                showName("");
              }}
            />
          ) : (
            <p className="reveal mt-6 short:mt-3 font-mono text-[11px] uppercase leading-relaxed tracking-wider text-mute" style={order(1)}>
              <span className="max-md:hidden">
                Currently working with <Clients />
                <br />
                Based in Italy ·{" "}
              </span>
              Open to freelance · <GetInTouch />
            </p>
          )}
        </div>

        <nav aria-label="Links" className="reveal flex flex-wrap gap-x-5 gap-y-1 max-[359px]:[&_svg]:hidden md:flex-col md:items-end md:gap-2" style={order(2)}>
          {contacts.map((c) => (
            <LinkPill key={c.name} {...c} />
          ))}
        </nav>
      </div>
    </main>
  );
}
