import { create } from "zustand";

/** One screenshot of the agent's browser, as streamed by the backend (`tool_output` / `browser_frame`). */
export type BrowserFrame = {
  callId: string;
  /** Something an <img> can show: a data: URL for live frames, an API URL for a saved one. */
  src: string;
  w: number;
  h: number;
  url: string;
  title: string;
  /** What the agent is doing right now, e.g. “Clicking “Sign in””. */
  label: string;
  step: number;
  /** The full-size frame taken when the tool call ended (live frames before it are scaled down). */
  final: boolean;
  /** Set when the page needs a person (captcha, refused sign-in, an approval on their phone). */
  needsHuman?: string | null;
};

const MAX_FRAMES = 40;

type BrowserFrameState = {
  frames: Record<string, BrowserFrame>;
  /** The browser step that is waiting for the person right now, if any. Cleared by the next frame that no longer needs them. */
  attention: { callId: string; reason: string } | null;
  clearAttention: () => void;
  setFrame: (callId: string, frame: BrowserFrame) => void;
  clear: () => void;
};

/**
 * Frames arrive several times a second, so they live outside the chat
 * reducer: only the card showing a call re-renders when its frame changes,
 * not the whole transcript. Only the newest frame per tool call is kept —
 * what a reloaded chat shows comes from the backend's saved frame instead.
 */
export const useBrowserFrames = create<BrowserFrameState>((set) => ({
  frames: {},
  attention: null,
  clearAttention: () => set({ attention: null }),
  setFrame: (callId, frame) =>
    set((s) => {
      const frames = { ...s.frames };
      delete frames[callId]; // re-insert so object order stays oldest → newest
      frames[callId] = frame;
      const ids = Object.keys(frames);
      for (const old of ids.slice(0, Math.max(0, ids.length - MAX_FRAMES))) delete frames[old];
      const attention = frame.needsHuman
        ? { callId, reason: frame.needsHuman }
        : frame.final
          ? null
          : s.attention;
      return { frames, attention };
    }),
  clear: () => set({ frames: {}, attention: null }),
}));

/** Parses the JSON the backend puts in a `browser_frame` event. Returns null for anything unusable. */
export function parseBrowserFrame(callId: string, raw: string): BrowserFrame | null {
  try {
    const d = JSON.parse(raw) as Record<string, unknown>;
    if (typeof d.image !== "string" || d.image.length === 0) return null;
    return {
      callId,
      src: `data:image/jpeg;base64,${d.image}`,
      w: typeof d.w === "number" ? d.w : 0,
      h: typeof d.h === "number" ? d.h : 0,
      url: typeof d.url === "string" ? d.url : "",
      title: typeof d.title === "string" ? d.title : "",
      label: typeof d.label === "string" ? d.label : "",
      step: typeof d.step === "number" ? d.step : 0,
      final: d.final === true,
      needsHuman: typeof d.needs_human === "string" && d.needs_human ? d.needs_human : null,
    };
  } catch {
    return null;
  }
}
