import { Users } from "lucide-react";
import { agentHue, type MentionOption } from "@/features/groups/group-util";

/** The @-autocomplete list shown above the composer in group chats. It is
 * purely presentational: the composer owns the keyboard handling. */
export function MentionMenu({
  options,
  activeIndex,
  onPick,
}: {
  options: MentionOption[];
  activeIndex: number;
  onPick: (name: string) => void;
}) {
  return (
    <div
      role="listbox"
      aria-label="Mention a participant"
      className="absolute right-4 bottom-full left-4 z-20 mb-1 max-h-60 overflow-y-auto rounded-lg border border-border bg-elevated p-1 shadow-panel animate-enter"
    >
      {options.map((o, i) => (
        <button
          key={o.name}
          type="button"
          role="option"
          aria-selected={i === activeIndex}
          // mousedown, not click: keep focus in the textarea
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(o.name);
          }}
          className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left ${
            i === activeIndex ? "bg-hover" : "hover:bg-hover/60"
          }`}
        >
          {o.name === "everyone" ? (
            <span className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-hover text-muted">
              <Users size={13} />
            </span>
          ) : (
            <span
              className="agent-avatar flex size-6 shrink-0 items-center justify-center rounded-sm font-mono text-2xs uppercase"
              style={{ "--h": agentHue(o.name) } as React.CSSProperties}
            >
              {o.name.slice(0, 1)}
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm text-fg">@{o.name}</span>
            {o.description && (
              <span className="block truncate text-2xs text-muted">{o.description}</span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}
