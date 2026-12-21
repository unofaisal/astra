import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { Toaster } from "sonner";
import { ErrorBoundary } from "@/app/error-boundary";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HarkShell } from "@/features/shell/hark-shell";
import { UiGallery } from "@/features/ui/gallery";
import { createQueryClient } from "@/lib/query";

/** `?ui-gallery` shows every card and panel type from sample specs (a design reference, not part of the product). */
const galleryRequested = () => typeof window !== "undefined" && new URLSearchParams(window.location.search).has("ui-gallery");

export function App({ queryClient: provided }: { queryClient?: QueryClient } = {}) {
  // One client for the life of the page (tests pass their own, e.g. one that doesn't retry).
  const [created] = useState(() => provided ?? createQueryClient());
  const queryClient = provided ?? created;
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <TooltipProvider>
            {galleryRequested() ? <UiGallery /> : <HarkShell />}
            <Toaster
              theme="dark"
              position="bottom-right"
              toastOptions={{ className: "!bg-elevated !text-fg !border-border !shadow-panel !font-sans" }}
            />
          </TooltipProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
