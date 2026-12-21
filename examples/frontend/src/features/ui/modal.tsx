import type { ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { SurfaceProvider, type Surface } from "@/features/ui/tone";

/** A roomy dialog for a panel's maximised view or its settings; closes with Esc, the X or a click outside. */
export function Modal({
  open,
  onOpenChange,
  title,
  surface = "glass",
  wide = false,
  children,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  surface?: Surface;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 animate-fade bg-[rgb(14_16_24/0.6)] backdrop-blur-xl" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className={`fixed top-1/2 left-1/2 z-50 max-h-[88vh] ${wide ? "w-[min(820px,calc(100vw-2rem))]" : "w-[min(520px,calc(100vw-2rem))]"} -translate-x-1/2 -translate-y-1/2 animate-enter overflow-auto rounded-[28px] p-6 shadow-[0_24px_60px_rgb(0_0_0/0.4)] outline-none ${surface === "paper" ? "bg-paper text-paper-fg" : "glass-strong bg-[rgb(40_42_52/0.94)] text-fg backdrop-blur-xl"}`}
        >
          <SurfaceProvider value={surface}>
            <div className="mb-4 flex items-center justify-between gap-3">
              <DialogPrimitive.Title className="text-[17px] font-normal">
                {title}
              </DialogPrimitive.Title>
              <DialogPrimitive.Close
                aria-label="Close"
                className="grid size-9 place-items-center rounded-full bg-white/10 hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-white"
              >
                <X size={17} />
              </DialogPrimitive.Close>
            </div>
            {children}
          </SurfaceProvider>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
