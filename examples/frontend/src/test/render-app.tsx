import { render } from "@testing-library/react";
import { beforeEach } from "vitest";
import { App } from "@/app/app";
import { useUi } from "@/app/ui-store";
import { createQueryClient } from "@/lib/query";
import { usePanels } from "@/features/panels/panel-store";
import { useLocationStore } from "@/features/weather/location-store";

/** jsdom has no layout: say whether the window counts as "wide" (panels beside the chat). */
export function setWide(wide: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: /min-width:\s*900px/.test(query) ? wide : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

/** Render the whole app at `url`, with a query client that fails fast. */
export function openApp(url = "/") {
  window.history.replaceState({}, "", url);
  return render(<App queryClient={createQueryClient({ retry: false })} />);
}

/** Call once at the top of a test file: every test starts from a clean slate. */
export function resetAppBeforeEach() {
  beforeEach(() => {
    localStorage.clear();
    usePanels.getState().reset();
    usePanels.getState().setOpen(true);
    useLocationStore.setState({ coords: null, status: "idle", unit: "c" });
    useUi.setState({ searchOpen: false, accountOpen: false, accountView: "root", projectDialog: null, groupDialog: null, inspectorOpen: false });
    setWide(true);
  });
}
