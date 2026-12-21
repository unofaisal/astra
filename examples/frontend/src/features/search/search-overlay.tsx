import { useEffect, useId, useMemo, useRef, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { FolderOpen, Loader2, MessageSquare, Search, Users } from "lucide-react";
import { useUi } from "@/app/ui-store";
import { relativeTime } from "@/features/chat/transform";
import { useAppLocation } from "@/features/location/use-app-location";
import { useSessionRows } from "@/features/sessions/use-sessions";
import { highlightPieces } from "./highlight";
import { MIN_QUERY, useSearch } from "./use-search";

type Item = {
  key: string;
  kind: "project" | "chat" | "group";
  title: string;
  detail: string;
  time?: number;
  open: () => void;
};

function Marked({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlightPieces(text, query).map((p, i) =>
        p.match ? (
          <mark key={i} className="rounded-xs bg-accent/25 px-0.5 text-fg">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

const ICON = { project: FolderOpen, chat: MessageSquare, group: Users } as const;
const HEADING = { project: "Projects", chat: "Chats", group: "Group chats" } as const;

/**
 * Search everything: chats (by title and message text), group chats and
 * projects. Arrow keys move through the results, Enter opens one, Esc closes.
 * With nothing typed it offers your latest chats.
 */
export function SearchOverlay() {
  const open = useUi((s) => s.searchOpen);
  const close = useUi((s) => s.closeSearch);
  const { goChat, goProjects } = useAppLocation();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);

  const search = useSearch(query);
  const recent = useSessionRows({ limit: 6 });
  const q = query.trim();

  const go = (fn: () => void) => () => {
    close();
    setQuery("");
    fn();
  };

  const items = useMemo<Item[]>(() => {
    if (!search.enabled) {
      return (recent.data ?? []).map((s) => ({
        key: `c:${s.session_id}`,
        kind: "chat" as const,
        title: s.title || "Untitled chat",
        detail: s.preview,
        time: s.last_active,
        open: go(() => goChat({ session: s.session_id })),
      }));
    }
    const r = search.data;
    if (!r) return [];
    return [
      ...r.projects.map((p) => ({
        key: `p:${p.project_id}`,
        kind: "project" as const,
        title: p.name,
        detail: p.description,
        time: p.last_active,
        open: go(() => goProjects(p.project_id)),
      })),
      ...r.sessions.map((s) => ({
        key: `c:${s.session_id}`,
        kind: "chat" as const,
        title: s.title || "Untitled chat",
        detail: s.snippet?.text || s.preview,
        time: s.last_active,
        open: go(() => goChat({ session: s.session_id })),
      })),
      ...r.groups.map((g) => ({
        key: `g:${g.group_id}`,
        kind: "group" as const,
        title: g.title || "Untitled group",
        detail: g.snippet?.text || g.participants.join(", "),
        time: g.last_active,
        open: go(() => goChat({ group: g.group_id })),
      })),
    ];
    // `go` only closes over stable callbacks
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.enabled, search.data, recent.data]);

  // New results → start from the top.
  useEffect(() => setActive(0), [q, items.length]);
  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (items.length ? (a + 1) % items.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (items.length ? (a - 1 + items.length) % items.length : 0));
    } else if (e.key === "Enter" && items[active] && !e.nativeEvent.isComposing) {
      e.preventDefault();
      items[active].open();
    }
  };

  const busy = search.enabled && (search.pending || search.isFetching);
  let lastKind: Item["kind"] | null = null;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => !o && close()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/40 backdrop-blur-xl data-[state=open]:animate-enter" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onKeyDown={onKeyDown}
          className="fixed top-[14vh] left-1/2 z-50 w-[min(594px,calc(100%-2rem))] -translate-x-1/2 focus:outline-none"
        >
          <DialogPrimitive.Title className="sr-only">Search</DialogPrimitive.Title>
          <div className="glass-strong flex h-12 items-center gap-3 rounded-full px-5">
            {busy ? (
              <Loader2 size={18} className="animate-spin text-muted" />
            ) : (
              <Search size={18} className="text-muted" strokeWidth={2.4} />
            )}
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search chats, groups and projects"
              aria-label="Search"
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={items[active] ? `${listId}-${active}` : undefined}
              className="min-w-0 flex-1 bg-transparent text-base text-fg placeholder:text-subtle focus:outline-none"
            />
            <kbd className="hidden rounded-sm border border-border px-1.5 py-0.5 font-mono text-2xs text-subtle sm:block">
              esc
            </kbd>
          </div>

          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label="Results"
            className="glass mt-2 max-h-[56vh] overflow-y-auto rounded-3xl p-2"
          >
            {q.length > 0 && q.length < MIN_QUERY && (
              <p className="px-3 py-4 text-sm text-muted">
                Keep typing — at least {MIN_QUERY} letters.
              </p>
            )}
            {search.enabled && search.isError && (
              <p role="alert" className="px-3 py-4 text-sm text-danger">
                Search failed.{" "}
                <button type="button" className="underline" onClick={() => search.refetch()}>
                  Try again
                </button>
              </p>
            )}
            {search.enabled && !search.isError && !busy && items.length === 0 && (
              <p className="px-3 py-4 text-sm text-muted">Nothing matches “{q}”.</p>
            )}
            {!search.enabled && q.length === 0 && items.length === 0 && !recent.isPending && (
              <p className="px-3 py-4 text-sm text-muted">
                No chats yet. Type to search once you have some.
              </p>
            )}
            {items.map((item, i) => {
              const Icon = ICON[item.kind];
              const heading = search.enabled ? HEADING[item.kind] : "Recent";
              const showHeading = lastKind !== item.kind || i === 0;
              lastKind = item.kind;
              return (
                <div key={item.key}>
                  {showHeading && (
                    <div className="px-3 pt-2 pb-1 text-2xs font-medium uppercase tracking-[0.14em] text-subtle">
                      {heading}
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    id={`${listId}-${i}`}
                    data-index={i}
                    aria-selected={i === active}
                    onMouseMove={() => setActive(i)}
                    onClick={item.open}
                    className={`flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors ${
                      i === active ? "bg-fg/12" : ""
                    }`}
                  >
                    <Icon size={16} className="shrink-0 text-muted" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] text-fg">
                        <Marked text={item.title} query={search.enabled ? q : ""} />
                      </span>
                      {item.detail && (
                        <span className="block truncate text-xs text-muted">
                          <Marked text={item.detail} query={search.enabled ? q : ""} />
                        </span>
                      )}
                    </span>
                    {item.time ? (
                      <span className="shrink-0 font-mono text-2xs text-subtle">
                        {relativeTime(item.time)}
                      </span>
                    ) : null}
                  </button>
                </div>
              );
            })}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
