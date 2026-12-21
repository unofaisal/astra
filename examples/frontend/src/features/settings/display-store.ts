import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/**
 * How much of the agent's working-out the chat shows. Both default to on.
 * Turning them off only hides the rows; the backend still streams and stores
 * everything, and the live browser view is not a "trace" — it stays.
 */
type DisplayState = {
  showReasoning: boolean;
  showToolTraces: boolean;
  setShowReasoning: (v: boolean) => void;
  setShowToolTraces: (v: boolean) => void;
};

export const useDisplay = create<DisplayState>()(
  persist(
    (set) => ({
      showReasoning: true,
      showToolTraces: true,
      setShowReasoning: (showReasoning) => set({ showReasoning }),
      setShowToolTraces: (showToolTraces) => set({ showToolTraces }),
    }),
    {
      name: "hark:display",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ showReasoning: s.showReasoning, showToolTraces: s.showToolTraces }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<DisplayState>;
        return {
          ...current,
          showReasoning:
            typeof p.showReasoning === "boolean" ? p.showReasoning : current.showReasoning,
          showToolTraces:
            typeof p.showToolTraces === "boolean" ? p.showToolTraces : current.showToolTraces,
        };
      },
    },
  ),
);
