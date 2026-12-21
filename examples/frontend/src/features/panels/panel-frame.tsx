import type { ReactNode } from "react";
import { ArrowUpToLine, MoreHorizontal, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { usePanels, type PanelId } from "./panel-store";

/**
 * The glass card every home panel lives in: icon, title and a ⋯ menu.
 * Moving to the top and removing are the same for every panel; a panel adds
 * its own entries (units, stop sharing…) through `menu`.
 */
export function PanelFrame({
  id,
  icon,
  title,
  menu,
  children,
}: {
  id: PanelId;
  icon: ReactNode;
  title: string;
  menu?: ReactNode;
  children: ReactNode;
}) {
  const moveToTop = usePanels((s) => s.moveToTop);
  const remove = usePanels((s) => s.remove);
  return (
    <section className="glass relative flex-none rounded-3xl p-4 animate-enter" aria-label={title}>
      <header className="mb-3 flex items-center gap-2.5 text-[15px] text-fg">
        <span className="flex size-6 items-center justify-center text-muted" aria-hidden>
          {icon}
        </span>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-normal">{title}</h2>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`${title} options`}
              className="rounded-md px-1 py-0.5 text-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <MoreHorizontal size={18} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44">
            {menu}
            {menu && <DropdownMenuSeparator />}
            <DropdownMenuItem onSelect={() => moveToTop(id)}>
              <ArrowUpToLine size={14} />
              Move to top
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => remove(id)} className="text-danger focus:text-danger">
              <X size={14} />
              Remove panel
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      {children}
    </section>
  );
}

/** A row inside a panel (a chat, a server, a tile of text). */
export function PanelRow({
  onClick,
  children,
  className = "",
}: {
  onClick?: () => void;
  children: ReactNode;
  className?: string;
}) {
  const cls = `mt-2 flex w-full items-center gap-3 rounded-xl bg-fg/8 px-3 py-2.5 text-left text-sm leading-snug text-fg first:mt-0 ${className}`;
  return onClick ? (
    <button type="button" onClick={onClick} className={`${cls} transition-colors hover:bg-fg/14`}>
      {children}
    </button>
  ) : (
    <div className={cls}>{children}</div>
  );
}

export function PanelEmpty({ children }: { children: ReactNode }) {
  return <p className="text-sm leading-relaxed text-muted">{children}</p>;
}
