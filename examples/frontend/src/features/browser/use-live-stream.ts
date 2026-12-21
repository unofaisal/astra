import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveInput } from "@/features/browser/live-input";
import { BASE_URL, type BrowserInputBody } from "@/lib/api";

export type StreamStatus = "off" | "connecting" | "live" | "none" | "closed";
export type StreamMeta = {
  url: string;
  title: string;
  needsHuman: string | null;
  w: number;
  h: number;
};

const wsUrl = (sessionId: string) =>
  `${BASE_URL.replace(/^http/, "ws")}/sessions/${encodeURIComponent(sessionId)}/browser/stream`;

/**
 * The agent's browser, live: JPEG frames over a WebSocket, drawn as they arrive (a playing video moves,
 * a page that loads fills in) rather than one picture per step. The newest frame always wins, so a slow
 * connection shows a lower frame rate, never a lag. Reconnects with a short back-off; stops for good when the
 * server says there is no browser for this chat (`none`) or it was closed. Also carries the viewer's
 * input back (`send`), which is much quicker than one HTTP request per click.
 */
export function useLiveStream(sessionId: string | null, enabled: boolean) {
  const [src, setSrc] = useState<string | null>(null);
  const [meta, setMeta] = useState<StreamMeta | null>(null);
  const [status, setStatus] = useState<StreamStatus>("off");
  const [notice, setNotice] = useState<string | null>(null);
  const ws = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!enabled || !sessionId || typeof WebSocket === "undefined") {
      setStatus("off");
      return;
    }
    let stop = false;
    let ended = false;
    let attempt = 0;
    let timer: number | undefined;
    let current: string | null = null;

    const connect = () => {
      setStatus("connecting");
      let socket: WebSocket;
      try {
        socket = new WebSocket(wsUrl(sessionId));
      } catch {
        setStatus("off");
        return;
      }
      socket.binaryType = "blob";
      ws.current = socket;
      socket.onmessage = (e: MessageEvent) => {
        if (typeof e.data === "string") {
          let m: Record<string, unknown>;
          try {
            m = JSON.parse(e.data) as Record<string, unknown>;
          } catch {
            return;
          }
          if (m.type === "meta") {
            setMeta({
              url: String(m.url ?? ""),
              title: String(m.title ?? ""),
              needsHuman: typeof m.needs_human === "string" && m.needs_human ? m.needs_human : null,
              w: Number(m.w) || 0,
              h: Number(m.h) || 0,
            });
          } else if (m.type === "none" || m.type === "closed") {
            ended = true;
            setStatus(m.type);
          } else if (m.type === "busy" || m.type === "error") {
            setNotice(String(m.message ?? "The agent is using the browser right now."));
          }
          return;
        }
        const url = URL.createObjectURL(e.data as Blob);
        const old = current;
        current = url;
        setSrc(url);
        setStatus("live");
        attempt = 0;
        if (old) window.setTimeout(() => URL.revokeObjectURL(old), 1000); // the <img> may still be decoding it
      };
      socket.onclose = () => {
        if (ws.current === socket) ws.current = null;
        if (stop || ended) return;
        setStatus("connecting");
        timer = window.setTimeout(connect, Math.min(5000, 400 * 2 ** attempt++));
      };
    };
    connect();

    return () => {
      stop = true;
      window.clearTimeout(timer);
      ws.current?.close();
      ws.current = null;
      if (current) URL.revokeObjectURL(current);
      setSrc(null);
      setStatus("off");
    };
  }, [sessionId, enabled]);

  /** Sends the viewer's input over the stream. Returns false when there is no open connection (use HTTP then). */
  const send = useCallback(
    (body: BrowserInputBody | LiveInput) => {
      const s = ws.current;
      if (!s || s.readyState !== WebSocket.OPEN) return false;
      s.send(JSON.stringify(body));
      return true;
    },
    [],
  );

  return { src, meta, status, notice, send, clearNotice: () => setNotice(null) };
}
