import { Compass, FileText, ListTree, Wrench } from "lucide-react";
import { APP_NAME } from "@/lib/brand";

const STARTERS = [
  { icon: Compass, text: "What can you help me with?" },
  { icon: Wrench, text: "What tools do you have available?" },
  { icon: FileText, text: "Summarize last week's usage in a short report." },
  { icon: ListTree, text: "Help me plan a multi-step task." },
];

/** A new, empty chat: a greeting and a few one-tap ways to begin. */
export function EmptyState({
  onPick,
  projectName,
}: {
  onPick: (text: string) => void;
  /** Set when the chat will start inside a project. */
  projectName?: string | null;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[512px] flex-1 flex-col justify-center px-4 py-8 animate-enter">
      <h1 className="font-display text-[34px] leading-[1.05] tracking-tight text-fg">
        What's on
        <br />
        your mind?
      </h1>
      <p className="mt-3 text-sm leading-relaxed text-muted">
        {projectName ? (
          <>
            This chat will live in <b className="font-medium text-fg">{projectName}</b> and follow
            its instructions.
          </>
        ) : (
          <>Ask {APP_NAME} anything, or start from one of these.</>
        )}
      </p>
      <div className="mt-5 flex flex-wrap gap-2">
        {STARTERS.map((s) => (
          <button
            key={s.text}
            type="button"
            onClick={() => onPick(s.text)}
            className="glass flex items-center gap-2 rounded-full px-3.5 py-2 text-left text-sm text-fg transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            <s.icon size={14} className="shrink-0 text-muted" />
            {s.text}
          </button>
        ))}
      </div>
    </div>
  );
}
