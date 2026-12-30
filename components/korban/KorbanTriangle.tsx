"use client";

/**
 * KorbanTriangle
 *
 * Korban's two voices on the takeoff page - the walkthrough, which says what
 * to do next, and Korban Thinks, which says what it has noticed - used to be
 * two cards across the top of the sheet. They were read once and then sat
 * there taking a fifth of the working height.
 *
 * Each is now a small triangle on the bid type row, with nothing written
 * under it. While it has something that has not been read it stays lit, and
 * every four seconds a light sweeps across it - one quiet movement, not a
 * pulse, because the thing the walkthrough points at is already pulsing and
 * two pulses at once is noise. Something urgent is red and sweeps every two
 * seconds. Once everything has been checked off it drops to a faint outline.
 *
 * Click it and it slides left, making room for the prompt on one line, with
 * a box at the end to clear it.
 *
 * It can still be dragged anywhere on the page; a double click puts it back.
 */

import { useEffect, useId, useRef, useState } from "react";

export type KorbanTrianglePrompt = {
  /** Stays the same for as long as the prompt means the same thing. */
  id: string;
  text: string;
  /** Shown on hover, for the reader who wants the reason. */
  detail?: string;
  /** alert is urgent: red, and twice the pulse. */
  tone?: "note" | "warn" | "alert";
};

const COLORS = {
  orange: { stroke: "#F97316", fill: "rgba(249,115,22,0.16)", glow: "249,115,22", text: "text-orange-200", box: "accent-orange-500" },
  amber: { stroke: "#FBBF24", fill: "rgba(251,191,36,0.16)", glow: "251,191,36", text: "text-amber-100", box: "accent-amber-400" },
} as const;
const ALERT = { stroke: "#EF4444", fill: "rgba(239,68,68,0.2)", glow: "239,68,68" };

export type KorbanTriangleColor = keyof typeof COLORS;

/** How many cleared prompts are remembered per job. */
const KEEP = 80;

export function KorbanTriangle({
  label,
  color,
  prompts,
  storageKey,
  idleText = "Nothing new.",
  onHover,
  sweepDelay = 0,
}: {
  /** Its name. Read out by screen readers, and handed to onHover. */
  label: string;
  color: KorbanTriangleColor;
  /** What there is to say, most pressing first. */
  prompts: KorbanTrianglePrompt[];
  /** Cleared prompts are remembered under this, so they stay cleared on reload. */
  storageKey: string;
  /** What an open triangle says when there is nothing waiting. */
  idleText?: string;
  /** Told the name while the cursor is on the triangle, and null when it leaves. */
  onHover?: (label: string | null) => void;
  /** Seconds to hold the light back, so two triangles side by side do not sweep in step. */
  sweepDelay?: number;
}) {
  const [cleared, setCleared] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const clipId = useId();
  const press = useRef<{ x: number; y: number; dx: number; dy: number; moved: boolean } | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(`korbanCleared:${storageKey}`);
      const list = raw ? JSON.parse(raw) : [];
      setCleared(Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : []);
    } catch {
      setCleared([]);
    }
  }, [storageKey]);

  const waiting = prompts.filter((prompt) => !cleared.includes(prompt.id));
  const current = waiting[0] ?? null;
  /* Opened again after clearing, it still says what it last said - without the box. */
  const shown = current ?? prompts[0] ?? null;
  const urgent = waiting.some((prompt) => prompt.tone === "alert");
  const tone = COLORS[color];
  const paint = urgent ? ALERT : tone;

  function clearCurrent() {
    if (!current) return;
    const next = [...cleared.filter((id) => id !== current.id), current.id].slice(-KEEP);
    setCleared(next);
    try { localStorage.setItem(`korbanCleared:${storageKey}`, JSON.stringify(next)); } catch { /* no storage */ }
    if (waiting.length <= 1) setOpen(false);
  }

  /*
   * One press, two meanings: let go where you pressed and it opens; move
   * first and it is being carried somewhere else. Listeners sit on the
   * document so a fast drag cannot lose the triangle from under the cursor.
   */
  function onPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    const box = root.current?.getBoundingClientRect();
    if (!box) return;
    press.current = { x: event.clientX, y: event.clientY, dx: event.clientX - box.left, dy: event.clientY - box.top, moved: false };

    function move(e: PointerEvent) {
      const start = press.current;
      if (!start) return;
      if (!start.moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return;
      start.moved = true;
      const size = root.current?.getBoundingClientRect();
      setPosition({
        x: Math.min(Math.max(4, e.clientX - start.dx), window.innerWidth - (size?.width ?? 60) - 4),
        y: Math.min(Math.max(4, e.clientY - start.dy), window.innerHeight - (size?.height ?? 40) - 4),
      });
    }
    function up() {
      const start = press.current;
      press.current = null;
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      document.body.style.userSelect = "";
      if (start && !start.moved) setOpen((value) => !value);
    }
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    document.body.style.userSelect = "none";
  }

  const glowing = waiting.length > 0;
  /* Urgent sweeps at twice the rate. */
  const every = urgent ? "2s" : "4s";

  return (
    <div
      ref={root}
      className="flex items-center"
      style={position
        ? { position: "fixed", left: position.x, top: position.y, zIndex: 60, background: "rgba(11,11,11,0.94)", borderRadius: 10, padding: "4px 8px", border: "1px solid rgba(255,255,255,0.08)" }
        : undefined}
    >
      <style>{`
        /* A band of light crosses the triangle, then nothing until the next count. */
        @keyframes korbanTriangleSweep {
          0% { transform: translateX(-3px); }
          36%, 100% { transform: translateX(29px); }
        }
        .korban-triangle-sweep { animation: korbanTriangleSweep var(--kt-every) linear var(--kt-delay) infinite both; }
        @media (prefers-reduced-motion: reduce) {
          .korban-triangle-sweep { animation: none; opacity: 0; }
        }
      `}</style>

      <button
        onPointerDown={onPointerDown}
        onMouseEnter={() => onHover?.(label)}
        onMouseLeave={() => onHover?.(null)}
        onDoubleClick={() => { setPosition(null); setOpen(false); }}
        onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setOpen((value) => !value); } }}
        aria-expanded={open}
        aria-label={`${label}${glowing ? `, ${waiting.length} to read` : ""}`}
        className="flex shrink-0 touch-none select-none items-center p-0.5"
      >
        <svg width="26" height="22" viewBox="0 0 22 19" aria-hidden="true"
          style={glowing ? { filter: `drop-shadow(0 0 3px rgba(${paint.glow},0.75))` } : undefined}>
          <defs>
            <clipPath id={clipId}><path d="M11 1.6 L20.4 17.4 H1.6 Z" /></clipPath>
          </defs>
          {glowing ? (
            <>
              {/* Lit: filled and outlined in its colour, steady. */}
              <path d="M11 1.6 L20.4 17.4 H1.6 Z" fill={paint.fill} stroke={paint.stroke} strokeWidth="1.6" strokeLinejoin="round" />
              <g clipPath={`url(#${clipId})`}>
                <rect className="korban-triangle-sweep" x="-4" y="-4" width="4.5" height="30" fill="rgba(255,255,255,0.6)"
                  transform="skewX(-20)" style={{ ["--kt-every" as string]: every, ["--kt-delay" as string]: `${sweepDelay}s`, transformBox: "view-box" }} />
              </g>
            </>
          ) : (
            /* Everything checked off: a faint outline and nothing else. */
            <path d="M11 1.6 L20.4 17.4 H1.6 Z" fill="none" stroke={tone.stroke} strokeOpacity="0.22" strokeWidth="1.2" strokeLinejoin="round" />
          )}
        </svg>
      </button>
      {/* The prompt. The triangle does not move itself: this opens beside it,
          and on a row that is packed to the right that slides the triangle left. */}
      <div
        className="overflow-hidden transition-[max-width,opacity] duration-300 ease-out"
        style={{ maxWidth: open ? 740 : 0, opacity: open ? 1 : 0 }}
        aria-hidden={!open}
      >
        <div className="flex items-center gap-2 pl-1.5 pr-1">
          {shown ? (
            <>
              <p
                title={shown.detail ? `${shown.text}\n\n${shown.detail}` : shown.text}
                className={`max-w-[640px] truncate text-[11px] ${shown.tone === "alert" ? "text-red-200" : current ? tone.text : "text-zinc-500"}`}
              >
                {shown.text}
              </p>
              {waiting.length > 1 && (
                <span className="shrink-0 font-mono text-[9px] text-zinc-500">1/{waiting.length}</span>
              )}
              {current && <input
                type="checkbox"
                checked={false}
                onChange={clearCurrent}
                tabIndex={open ? 0 : -1}
                title="Clear this"
                aria-label="Clear this prompt"
                className={`h-3 w-3 shrink-0 cursor-pointer ${tone.box}`}
              />}
            </>
          ) : (
            <p className="whitespace-nowrap text-[11px] text-zinc-500">{idleText}</p>
          )}
        </div>
      </div>
    </div>
  );
}
