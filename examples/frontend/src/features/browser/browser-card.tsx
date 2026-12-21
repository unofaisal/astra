import { useEffect, useMemo, useRef, useState } from "react";
import { BASE_URL } from "@/lib/api";
import { liveHandlers } from "@/features/browser/live-input";
import { toast } from "sonner";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  AlertCircle,
  Check,
  Globe,
  Hand,
  ListChecks,
  Loader2,
  Maximize2,
  Minimize2,
  MousePointer2,
  X,
} from "lucide-react";
import { browserFrameUrl } from "@/lib/api";
import type { ToolCall } from "@/lib/types";
import { useChatContext } from "@/features/chat/use-chat";
import { useBrowserFrames, type BrowserFrame } from "@/features/browser/browser-store";
import { describeCall, friendlyError } from "@/features/browser/browser-util";
import { FORWARDED_KEYS, useTakeover } from "@/features/browser/use-takeover";
import { useActionRunner } from "@/features/ui/actions";
import { useLiveStream } from "@/features/browser/use-live-stream";

type PillState = "running" | "done" | "error" | "attention";

/** The pill that says what the agent is doing, in the Hark style: light, rounded, with a state icon. */
function Pill({ state, text }: { state: PillState; text: string }) {
  const Icon =
    state === "running"
      ? Loader2
      : state === "error"
        ? AlertCircle
        : state === "attention"
          ? Hand
          : Check;
  const colour =
    state === "running"
      ? "animate-spin"
      : state === "error"
        ? "text-[#c0392b]"
        : state === "attention"
          ? "text-[#c77700]"
          : "text-[#1f9d55]";
  return (
    <span
      role="status"
      className="flex h-10 min-w-0 items-center gap-2 rounded-full bg-[rgb(241_241_244/0.96)] px-4 text-[15px] text-[#15161a]"
    >
      <Icon size={16} className={`shrink-0 ${colour}`} />
      <span className="truncate">{text}</span>
    </span>
  );
}

const roundBtn =
  "grid size-10 shrink-0 place-items-center rounded-full bg-[rgb(241_241_244/0.96)] text-[#111] transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";
const pillBtn =
  "flex h-10 shrink-0 items-center gap-2 rounded-full bg-[#15161a] px-4 text-[15px] text-white transition-transform hover:scale-[1.03] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";

function Steps({ calls, onClose }: { calls: ToolCall[]; onClose: () => void }) {
  return (
    <div className="absolute inset-3 z-10 overflow-auto rounded-2xl bg-[rgb(120_120_124/0.82)] p-4 text-sm text-white backdrop-blur-md">
      <button
        type="button"
        onClick={onClose}
        aria-label="Close steps"
        className="absolute top-2.5 right-3 text-white/80 hover:text-white"
      >
        <X size={18} />
      </button>
      <h5 className="mb-4 text-sm font-normal text-white/75">Task progress</h5>
      <ol className="space-y-3.5">
        {calls.map((c) => (
          <li key={c.callId} className="flex gap-3 leading-snug">
            <span
              aria-hidden="true"
              className={`mt-1.5 size-[7px] shrink-0 rounded-full ${c.status === "error" ? "bg-[#ff7b7b]" : c.status === "running" ? "animate-pulse bg-white" : "bg-[#7be08f]"}`}
            />
            <span>
              {describeCall(c)}
              {c.status === "error" && c.error && (
                <span className="block text-xs text-white/70">{friendlyError(c.error)}</span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Fullscreen({
  open,
  onOpenChange,
  src,
  frame,
  pill,
  controllable,
  startInControl,
  sessionId,
  callId,
  alt,
  onContinue,
  stream,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  src: string | null;
  frame?: BrowserFrame;
  pill: React.ReactNode;
  controllable: boolean;
  startInControl: boolean;
  sessionId: string | null;
  callId: string | null;
  alt: string;
  onContinue: () => void;
  stream: ReturnType<typeof useLiveStream>;
}) {
  const [control, setControl] = useState(false);
  const input = useTakeover(
    sessionId,
    callId,
    stream.status === "live" ? (b) => stream.send(b) : undefined,
  );
  const live = useMemo(() => liveHandlers(stream.send), [stream.send]);
  const [desktop, setDesktop] = useState(import.meta.env.VITE_DESKTOP_URL as string | undefined);
  useEffect(() => {
    if (!open) return;
    fetch(`${BASE_URL}/settings`)
      .then((r) => r.json())
      .then((s) => s.desktop_url && setDesktop(s.desktop_url))
      .catch(() => {});
  }, [open]);
  const active = control && controllable;
  const raw = active && stream.status === "live";
  // Opened from "Take over": go straight to controlling the page.
  useEffect(() => {
    if (open && startInControl) setControl(true);
  }, [open, startInControl]);

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(v) => {
        if (!v) setControl(false);
        onOpenChange(v);
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 animate-fade bg-[rgb(14_16_24/0.72)] backdrop-blur-2xl" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 grid place-items-center p-4 outline-none"
          onOpenAutoFocus={(e) => {
            if (!controllable) e.preventDefault();
          }}
        >
          <DialogPrimitive.Title className="sr-only">Live browser view</DialogPrimitive.Title>
          <DialogPrimitive.Close asChild>
            <button
              type="button"
              aria-label="Close"
              className={`${roundBtn} absolute top-2 left-2 size-12 bg-white`}
            >
              <X size={20} />
            </button>
          </DialogPrimitive.Close>
          <div className="w-[min(1280px,94vw,140vh)]">
            <div
              tabIndex={active ? 0 : -1}
              aria-label={active ? "Browser controls: click, type and scroll here" : undefined}
              ref={(el) => {
                if (el && active) el.focus();
              }}
              onKeyUp={(e) => raw && live.onKeyUp(e)}
              onPaste={(e) => raw && stream.send({ kind: "paste", text: e.clipboardData.getData("text") })}
              onKeyDown={(e) => {
                if (raw) return live.onKeyDown(e);
                if (!active || e.metaKey || e.ctrlKey || e.altKey) return;
                if (e.key.length === 1) {
                  e.preventDefault();
                  input.type(e.key);
                } else if (FORWARDED_KEYS.has(e.key)) {
                  e.preventDefault();
                  input.key(e.key);
                }
              }}
              onWheel={(e) => {
                if (raw) stream.send({ kind: "wheel", dx: e.deltaX, dy: e.deltaY });
                else if (active) input.scroll(e.deltaY);
              }}
              className={`relative overflow-hidden rounded-md bg-white outline-none ${active ? "ring-2 ring-white" : ""}`}
            >
              {desktop && active ? (
                <iframe title="Remote desktop" src={desktop} className="block aspect-[16/10] w-full" />
              ) : src ? (
                <img
                  src={src}
                  alt={alt}
                  draggable={false}
                  {...(raw
                    ? { onMouseDown: live.onMouseDown, onMouseUp: live.onMouseUp, onMouseMove: live.onMouseMove, onContextMenu: live.onContextMenu }
                    : {})}
                  onClick={(e) => {
                    if (!active || raw) return;
                    const r = e.currentTarget.getBoundingClientRect();
                    input.click((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
                  }}
                  style={{ aspectRatio: frame?.w && frame?.h ? `${stream.meta?.w || frame.w} / ${stream.meta?.h || frame.h}` : "16 / 9" }}
                  className="block w-full select-none object-contain"
                />
              ) : (
                <div className="grid aspect-video w-full place-items-center text-sm text-[#666]">
                  No preview yet
                </div>
              )}
              {input.busy && (
                <Loader2
                  size={18}
                  className="absolute top-3 right-3 animate-spin text-[#444]"
                  aria-label="Working"
                />
              )}
            </div>
            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2.5">
              <span
                className="flex min-w-0 items-center gap-2 text-xs text-white/70"
                title={frame?.title || undefined}
              >
                <Globe size={13} className="shrink-0" />
                <span className="truncate">{stream.meta?.url || frame?.url || "about:blank"}</span>
              </span>
              <span className="flex min-w-0 flex-wrap items-center justify-end gap-2.5">
                <button
                  type="button"
                  aria-pressed={active}
                  disabled={!controllable}
                  title={
                    controllable ? undefined : "Available when the agent is not using the browser"
                  }
                  onClick={() => setControl((c) => !c)}
                  className={`flex h-10 items-center gap-2 rounded-full px-4 text-[15px] disabled:cursor-not-allowed disabled:opacity-40 ${active ? "bg-white text-[#15161a]" : "bg-[rgb(241_241_244/0.96)] text-[#15161a]"}`}
                >
                  <MousePointer2 size={15} />
                  {active ? "You are in control" : "Take control"}
                </button>
                {active && (
                  <button
                    type="button"
                    onClick={() => {
                      onContinue();
                      setControl(false);
                      onOpenChange(false);
                    }}
                    className={pillBtn}
                  >
                    <Check size={15} />
                    Done, continue
                  </button>
                )}
                {pill}
                <DialogPrimitive.Close asChild>
                  <button type="button" aria-label="Collapse" className={roundBtn}>
                    <Minimize2 size={18} />
                  </button>
                </DialogPrimitive.Close>
              </span>
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/**
 * The live view of the agent's browser, shown inside the chat while it works
 * and kept (as the last frame) afterwards. One card per run of browser steps:
 * what the agent does after a card or a paragraph gets a new one below.
 * It is not a trace: it stays when traces are hidden.
 */
export function BrowserCard({
  calls,
  streaming,
  live: watch = false,
}: {
  calls: ToolCall[];
  streaming: boolean;
  /** The newest browser view in the chat: connect to the live stream. */ live?: boolean;
}) {
  const sessionId = useChatContext().activeSessionId;
  const run = useActionRunner();
  const [stepsOpen, setStepsOpen] = useState(false);
  const [full, setFull] = useState(false);
  const [takeOver, setTakeOver] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  const figure = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(true);
  const [tabVisible, setTabVisible] = useState(true);
  useEffect(() => {
    const el = figure.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), {
      rootMargin: "200px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    const on = () => setTabVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  // Frames only flow while someone can see them: the card is on screen and the tab is in front.
  const stream = useLiveStream(useChatContext().activeSessionId, watch && inView && tabVisible);
  useEffect(() => {
    if (stream.notice) {
      toast(stream.notice);
      stream.clearNotice();
    }
  }, [stream]);

  const ids = useMemo(() => calls.map((c) => c.callId), [calls]);
  const live = useBrowserFrames((s) => {
    for (let i = ids.length - 1; i >= 0; i--) {
      const f = s.frames[ids[i]];
      if (f) return f;
    }
    return undefined;
  });
  const attention = useBrowserFrames((s) =>
    s.attention && ids.includes(s.attention.callId) ? s.attention : null,
  );

  const last = calls[calls.length - 1];
  const runningCall = streaming ? calls.find((c) => c.status === "running") : undefined;
  // Closing the browser leaves no frame of its own; show the call before it.
  const shown = [...calls].reverse().find((c) => c.toolName !== "browser_close") ?? last;
  const savedSrc =
    !live && sessionId && shown && shown.status !== "running"
      ? browserFrameUrl(sessionId, shown.callId)
      : null;
  const liveSrc = stream.status === "live" ? stream.src : null;
  const src = liveSrc ?? live?.src ?? (savedSrc && broken !== savedSrc ? savedSrc : null);

  const humanReason = attention?.reason ?? stream.meta?.needsHuman ?? null;
  const needsMe = !runningCall && !streaming && humanReason !== null;
  const failed = !runningCall && !needsMe && last?.status === "error";
  const state: PillState = runningCall
    ? "running"
    : needsMe
      ? "attention"
      : failed
        ? "error"
        : "done";
  const text = runningCall
    ? live?.label || describeCall(runningCall)
    : needsMe
      ? `Needs you: ${humanReason}`.slice(0, 90)
      : failed
        ? friendlyError(last?.error).slice(0, 80)
        : live?.label || (last ? describeCall(last) : "Browser");
  const pill = <Pill state={state} text={text} />;
  const alt = live?.title ? `Browser showing ${live.title}` : "Browser view";
  const open = (control: boolean) => {
    setTakeOver(control);
    setFull(true);
  };
  const resume = () => {
    useBrowserFrames.getState().clearAttention();
    void run({
      id: "resume",
      label: "Continue",
      message: "I finished the step in the browser. Please continue.",
      silent: true,
    });
  };

  return (
    <>
      <figure
        ref={figure}
        aria-label="Live view of the browser"
        className="relative m-0 aspect-video w-full overflow-hidden rounded-[26px] bg-white shadow-[0_10px_30px_rgb(0_0_0/0.25)]"
      >
        {src ? (
          <img
            src={src}
            alt={alt}
            draggable={false}
            onError={() => savedSrc && setBroken(savedSrc)}
            className="size-full object-cover object-top"
          />
        ) : (
          <div className="grid size-full place-items-center text-sm text-[#666]">
            {streaming ? "Starting the browser…" : "No preview was saved for this step"}
          </div>
        )}
        {liveSrc && (
          <span className="absolute top-3 left-3 z-20 flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 text-[11px] tracking-wide text-white uppercase backdrop-blur-sm">
            <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-[#ff4d4d]" />
            Live
          </span>
        )}
        {stepsOpen && <Steps calls={calls} onClose={() => setStepsOpen(false)} />}
        <div className="absolute right-3 bottom-3 left-3 z-20 flex items-center justify-end gap-2.5">
          <div className="min-w-0">{pill}</div>
          {needsMe && (
            <button type="button" onClick={() => open(true)} className={pillBtn}>
              <MousePointer2 size={15} />
              Take over
            </button>
          )}
          <button
            type="button"
            aria-label="Steps"
            aria-pressed={stepsOpen}
            onClick={() => setStepsOpen((o) => !o)}
            className={roundBtn}
          >
            <ListChecks size={18} />
          </button>
          <button
            type="button"
            aria-label="Expand"
            onClick={() => open(false)}
            className={roundBtn}
          >
            <Maximize2 size={18} />
          </button>
        </div>
      </figure>
      <Fullscreen
        open={full}
        onOpenChange={setFull}
        src={src}
        frame={live}
        pill={pill}
        controllable={!streaming && Boolean(sessionId) && Boolean(src)}
        startInControl={takeOver}
        sessionId={sessionId}
        callId={live?.callId ?? shown?.callId ?? null}
        alt={alt}
        onContinue={resume}
        stream={stream}
      />
    </>
  );
}
