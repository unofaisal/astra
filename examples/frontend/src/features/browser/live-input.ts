import type { KeyboardEvent, MouseEvent } from "react";

export type LiveInput = {
  kind: "move" | "down" | "up" | "wheel" | "keydown" | "keyup" | "paste";
  x?: number; y?: number; dx?: number; dy?: number;
  button?: string; n?: number; key?: string; text?: string;
};

const BUTTONS = ["left", "middle", "right"];

/** Forwards the mouse and keyboard as they happen, so drag, hover, selection and shortcuts work. */
export function liveHandlers(send: (m: LiveInput) => unknown) {
  let next: LiveInput | null = null;
  const at = (e: MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  const button = (kind: "down" | "up", e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    next = null;
    send({ kind, ...at(e), button: BUTTONS[e.button] ?? "left", n: e.detail || 1 });
  };
  const key = (kind: "keydown" | "keyup", e: KeyboardEvent) => {
    // Let the browser raise a paste event for Ctrl/Cmd+V.
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") return;
    e.preventDefault();
    e.stopPropagation();
    send({ kind, key: e.key === "Meta" ? "Control" : e.key });
  };
  return {
    onMouseDown: (e: MouseEvent<HTMLElement>) => {
      (e.currentTarget.closest("[tabindex]") as HTMLElement | null)?.focus();
      button("down", e);
    },
    onMouseUp: (e: MouseEvent<HTMLElement>) => button("up", e),
    onMouseMove: (e: MouseEvent<HTMLElement>) => {
      const queued = next !== null;
      next = { kind: "move", ...at(e) };
      if (!queued)
        requestAnimationFrame(() => {
          if (next) send(next);
          next = null;
        });
    },
    onContextMenu: (e: MouseEvent) => e.preventDefault(),
    onKeyDown: (e: KeyboardEvent) => key("keydown", e),
    onKeyUp: (e: KeyboardEvent) => key("keyup", e),
  };
}
