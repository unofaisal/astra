import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export const PANEL_IDS = ["weather", "recent", "groups", "connections", "usage"] as const;
export type PanelId = (typeof PANEL_IDS)[number];

export const DEFAULT_ORDER: PanelId[] = ["weather", "recent", "connections"];

const isPanelId = (v: unknown): v is PanelId =>
  typeof v === "string" && (PANEL_IDS as readonly string[]).includes(v);

/** Stored layouts can be stale or hand-edited: keep only known panels, once each. */
export function sanitizeOrder(raw: unknown): PanelId[] {
  if (!Array.isArray(raw)) return [...DEFAULT_ORDER];
  const seen = new Set<PanelId>();
  for (const v of raw) if (isPanelId(v)) seen.add(v);
  return [...seen];
}

type PanelState = {
  /** Whether the home panels are showing (the Home button toggles this). */
  open: boolean;
  order: PanelId[];
  /** Dismissed attention rows: key → the signature they were dismissed at. */
  dismissed: Record<string, string>;
  setOpen: (open: boolean) => void;
  toggleOpen: () => void;
  add: (id: PanelId) => void;
  remove: (id: PanelId) => void;
  moveToTop: (id: PanelId) => void;
  dismiss: (key: string, signature: string) => void;
  reset: () => void;
};

export const usePanels = create<PanelState>()(
  persist(
    (set) => ({
      open: true,
      order: [...DEFAULT_ORDER],
      dismissed: {},
      setOpen: (open) => set({ open }),
      toggleOpen: () => set((s) => ({ open: !s.open })),
      add: (id) => set((s) => (s.order.includes(id) ? s : { order: [...s.order, id] })),
      remove: (id) => set((s) => ({ order: s.order.filter((x) => x !== id) })),
      moveToTop: (id) => set((s) => ({ order: [id, ...s.order.filter((x) => x !== id)] })),
      dismiss: (key, signature) =>
        set((s) => ({ dismissed: { ...s.dismissed, [key]: signature } })),
      reset: () => set({ order: [...DEFAULT_ORDER], dismissed: {} }),
    }),
    {
      name: "hark:panels",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ open: s.open, order: s.order, dismissed: s.dismissed }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<PanelState>;
        return {
          ...current,
          open: typeof p.open === "boolean" ? p.open : current.open,
          order: p.order === undefined ? current.order : sanitizeOrder(p.order),
          dismissed: p.dismissed && typeof p.dismissed === "object" ? p.dismissed : {},
        };
      },
    },
  ),
);
