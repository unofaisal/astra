import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, apiErrorText, type BrowserInputBody } from "@/lib/api";
import { useBrowserFrames } from "@/features/browser/browser-store";

type InputReply = {
  image?: string;
  w?: number;
  h?: number;
  url?: string;
  title?: string;
  needs_human?: string | null;
};

/** Keys that are forwarded to the page as key presses (printable characters are batched into typed text). */
export const FORWARDED_KEYS = new Set([
  "Enter",
  "Backspace",
  "Tab",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/**
 * The person acting on the agent's browser (to sign in, solve a captcha …).
 * Every input is sent in order, one at a time, and the page's new frame that
 * the backend answers with is shown straight away. Typing is batched for a
 * moment so a word is one request, not one per letter.
 */
export function useTakeover(
  sessionId: string | null,
  callId: string | null,
  /** Sends over the live stream when one is open (returns false if not), so input is not one HTTP request each. */
  viaStream?: (body: BrowserInputBody) => boolean,
) {
  const queue = useRef<Promise<void>>(Promise.resolve());
  const typed = useRef("");
  const timer = useRef<number | undefined>(undefined);
  const [pending, setPending] = useState(0);

  const send = useCallback(
    (body: BrowserInputBody) => {
      if (!sessionId || !callId) return;
      if (viaStream?.(body)) return; // the stream shows the result live
      setPending((n) => n + 1);
      queue.current = queue.current.then(async () => {
        try {
          const out = (await api.browserInput(sessionId, body)) as InputReply;
          if (out.image) {
            useBrowserFrames.getState().setFrame(callId, {
              callId,
              src: `data:image/jpeg;base64,${out.image}`,
              w: out.w ?? 0,
              h: out.h ?? 0,
              url: out.url ?? "",
              title: out.title ?? "",
              label: "You are in control",
              step: 0,
              final: true,
              needsHuman: out.needs_human ?? null,
            });
          }
        } catch (err) {
          toast.error(apiErrorText(err));
        } finally {
          setPending((n) => n - 1);
        }
      });
    },
    [sessionId, callId, viaStream],
  );

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    if (typed.current) {
      const text = typed.current;
      typed.current = "";
      send({ kind: "type", text });
    }
  }, [send]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return {
    busy: pending > 0,
    click: (x: number, y: number) => {
      flush();
      send({ kind: "click", x, y });
    },
    type: (ch: string) => {
      typed.current += ch;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, 120);
    },
    key: (key: string) => {
      flush();
      send({ kind: "key", key });
    },
    scroll: (dy: number) => send({ kind: "scroll", dy }),
    refresh: () => send({ kind: "refresh" }),
  };
}
