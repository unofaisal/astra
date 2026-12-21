import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A text field that edits a name in place. Enter or clicking away saves,
 * Escape cancels. An empty or unchanged value counts as a cancel, so a
 * stray click can never wipe a name.
 */
export function InlineRename({
  value,
  placeholder,
  onSave,
  onCancel,
  className,
  label = "Name",
}: {
  value: string;
  placeholder?: string;
  onSave: (name: string) => void;
  onCancel: () => void;
  className?: string;
  label?: string;
}) {
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const finished = useRef(false); // Enter + the blur it causes must not save twice

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const commit = () => {
    if (finished.current) return;
    finished.current = true;
    const next = draft.trim();
    if (!next || next === value) onCancel();
    else onSave(next);
  };
  const cancel = () => {
    if (finished.current) return;
    finished.current = true;
    onCancel();
  };

  return (
    <input
      ref={ref}
      value={draft}
      maxLength={80}
      aria-label={label}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        }
      }}
      className={cn(
        "h-7 w-full rounded-sm border border-ring/50 bg-elevated px-2 text-sm text-fg placeholder:text-subtle focus:outline-none focus:ring-2 focus:ring-ring/30",
        className,
      )}
    />
  );
}
