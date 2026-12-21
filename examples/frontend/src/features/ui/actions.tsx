import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertCircle, Check, ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { ActionSpec } from "@/features/ui/spec";
import { SpecIcon } from "@/features/ui/icons";
import { useTokens } from "@/features/ui/tone";

/** What a host (the chat, the home column) answers when an action is chosen. */
export type ActionResult = void | { ok: boolean; message?: string };
export type ActionRunner = (
  action: ActionSpec,
  context?: { source?: string },
) => Promise<ActionResult> | ActionResult;

const ActionContext = createContext<ActionRunner>(async (a) => {
  if (a.href) window.open(a.href, "_blank", "noopener,noreferrer");
});
export const ActionProvider = ({ run, children }: { run: ActionRunner; children: ReactNode }) => (
  <ActionContext.Provider value={run}>{children}</ActionContext.Provider>
);
export const useActionRunner = () => useContext(ActionContext);

/** "Are you sure?" for a sensitive action, in the card's own look (not the red delete dialog). */
export function ConfirmGate({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel = "Confirm",
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  body?: string;
  confirmLabel?: string;
  onConfirm: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent title={title} description={body ?? "Please confirm to continue."}>
        <div className="flex justify-end gap-2 p-5">
          <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
                onOpenChange(false);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy && <Loader2 size={14} className="animate-spin" />}
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type Phase = "idle" | "busy" | "done" | "failed";

/**
 * One action as a button: asks first when it is sensitive, shows progress while
 * the host works, then a check (or the failure, with a retry) before settling back.
 */
export function ActionButton({
  action,
  size = "md",
  onResolved,
}: {
  action: ActionSpec;
  size?: "sm" | "md";
  onResolved?: (a: ActionSpec, result: ActionResult) => void;
}) {
  const t = useTokens();
  const run = useActionRunner();
  const [phase, setPhase] = useState<Phase>("idle");
  const [err, setErr] = useState("");
  const [asking, setAsking] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const go = useCallback(async () => {
    setPhase("busy");
    setErr("");
    try {
      const out = await run(action);
      if (out && out.ok === false) {
        setErr(out.message ?? "That didn't work.");
        setPhase("failed");
        return;
      }
      setPhase("done");
      onResolved?.(action, out);
      timer.current = window.setTimeout(() => setPhase("idle"), 1800);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "That didn't work.");
      setPhase("failed");
    }
  }, [action, run, onResolved]);

  const needsConfirm = Boolean(action.confirm) || action.sensitive;
  const variant = action.variant ?? "secondary";
  const height =
    size === "sm"
      ? "h-9 px-3.5 text-[14px] rounded-[11px]"
      : "h-11 px-5 text-[15px] rounded-[14px]";
  return (
    <>
      <button
        type="button"
        disabled={phase === "busy"}
        onClick={() => (needsConfirm ? setAsking(true) : void go())}
        aria-busy={phase === "busy"}
        title={phase === "failed" ? err : undefined}
        className={`${t.btn[variant]} ${height}`}
      >
        {phase === "busy" ? (
          <Loader2 size={15} className="animate-spin" />
        ) : phase === "done" ? (
          <Check size={15} />
        ) : phase === "failed" ? (
          <AlertCircle size={15} />
        ) : action.icon ? (
          <SpecIcon name={action.icon} size={15} />
        ) : null}
        <span>{phase === "failed" ? "Try again" : action.label}</span>
        {action.href && phase === "idle" && <ExternalLink size={13} className="opacity-60" />}
      </button>
      {phase === "failed" && (
        <span role="alert" className="sr-only">
          {err}
        </span>
      )}
      {needsConfirm && (
        <ConfirmGate
          open={asking}
          onOpenChange={setAsking}
          title={action.confirm?.title ?? action.label}
          body={action.confirm?.body}
          confirmLabel={action.confirm?.confirmLabel ?? action.label}
          onConfirm={go}
        />
      )}
    </>
  );
}
