import type { ReactNode } from "react";

/**
 * The slim title row under the floating top navigation: the conversation's
 * name (and a line under it), plus its actions. Shared by chats and group
 * chats so they look and behave alike.
 */
export function ConversationHeader({
  title,
  subtitle,
  actions,
}: {
  /** A node so the caller can swap in an inline rename field. */
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="mx-auto flex w-full max-w-[512px] flex-none items-center gap-2 px-4 pt-[76px] pb-2">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] text-fg">{title}</div>
        {subtitle && <div className="mt-0.5 truncate text-2xs text-muted">{subtitle}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
    </header>
  );
}
