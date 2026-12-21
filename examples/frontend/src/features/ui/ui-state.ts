import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/**
 * What the person did with a card, remembered across reloads: dismissed,
 * archived, or already answered (an approval that was approved). Keyed by the
 * card's id, so a card without an id is simply not remembered.
 */
type UiState = {
  hidden: Record<string, "dismissed" | "archived">;
  resolved: Record<string, string>;
  panelCollapsed: Record<string, boolean>;
  /** Forms already answered, with what was answered (secrets masked), so the card stays a card after a reload. */
  submitted: Record<string, { rows: { label: string; value: string }[] }>;
  setSubmitted: (key: string, rows: { label: string; value: string }[]) => void;
  clearSubmitted: (key: string) => void;
  hide: (id: string, how: "dismissed" | "archived") => void;
  unhide: (id: string) => void;
  resolve: (id: string, label: string) => void;
  setCollapsed: (id: string, v: boolean) => void;
};

const trim = <T>(o: Record<string, T>, max = 300): Record<string, T> => {
  const keys = Object.keys(o);
  return keys.length <= max ? o : Object.fromEntries(keys.slice(-max).map((k) => [k, o[k]]));
};

export const useUiState = create<UiState>()(
  persist(
    (set) => ({
      hidden: {},
      resolved: {},
      panelCollapsed: {},
      submitted: {},
      setSubmitted: (key, rows) =>
        set((s) => ({ submitted: trim({ ...s.submitted, [key]: { rows } }) })),
      clearSubmitted: (key) =>
        set((s) => {
          const next = { ...s.submitted };
          delete next[key];
          return { submitted: next };
        }),
      hide: (id, how) => set((s) => ({ hidden: trim({ ...s.hidden, [id]: how }) })),
      unhide: (id) =>
        set((s) => {
          const h = { ...s.hidden };
          delete h[id];
          return { hidden: h };
        }),
      resolve: (id, label) => set((s) => ({ resolved: trim({ ...s.resolved, [id]: label }) })),
      setCollapsed: (id, v) => set((s) => ({ panelCollapsed: { ...s.panelCollapsed, [id]: v } })),
    }),
    { name: "hark:ui-state", version: 1, storage: createJSONStorage(() => localStorage) },
  ),
);
