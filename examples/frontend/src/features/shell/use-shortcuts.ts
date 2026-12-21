import { useEffect } from "react";
import { useUi } from "@/app/ui-store";

/** Global keyboard shortcuts. Ctrl/⌘ + K opens (or closes) search from anywhere. */
export function useShortcuts() {
  const toggleSearch = useUi((s) => s.toggleSearch);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        toggleSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSearch]);
}
