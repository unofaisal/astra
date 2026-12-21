import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/** Initial for the avatar: the first letter of the name, else the product's. */
export function initialOf(name: string, fallback = "H"): string {
  const ch = name.trim().charAt(0);
  return ch ? ch.toUpperCase() : fallback;
}

type ProfileState = {
  name: string;
  setName: (name: string) => void;
};

/**
 * Who you are, for the avatar and the account sheet. The backend has no
 * accounts yet (everyone is one user), so this lives in the browser; it
 * moves to the server when login arrives.
 */
export const useProfile = create<ProfileState>()(
  persist(
    (set) => ({
      name: "",
      setName: (name) => set({ name: name.trim().slice(0, 60) }),
    }),
    {
      name: "hark:profile",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ name: s.name }),
    },
  ),
);
