import { Home, Search, SquarePen } from "lucide-react";
import { useUi } from "@/app/ui-store";
import { initialOf, useProfile } from "@/features/account/profile-store";
import { useChatContext } from "@/features/chat/use-chat";
import { useGroupsContext } from "@/features/groups/use-groups";
import { useAppLocation } from "@/features/location/use-app-location";
import { APP_NAME } from "@/lib/brand";

const ROUND =
  "glass absolute top-[18px] z-[6] flex size-12 items-center justify-center rounded-full text-fg transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70";

/**
 * The floating controls: Home (show/hide the panels), New chat, the Chat /
 * Projects switch, Search and your avatar. All of them are real buttons with
 * labels, reachable by keyboard.
 */
export function TopNav({
  panelsShown,
  onTogglePanels,
}: {
  panelsShown: boolean;
  onTogglePanels: () => void;
}) {
  const { view, goChat, goProjects } = useAppLocation();
  const chat = useChatContext();
  const groups = useGroupsContext();
  const openSearch = useUi((s) => s.openSearch);
  const openAccount = useUi((s) => s.openAccount);
  const name = useProfile((s) => s.name);

  const showingPanels = panelsShown;

  return (
    <nav aria-label="Primary">
      <button
        type="button"
        aria-label={showingPanels ? "Hide panels" : "Show panels"}
        aria-pressed={showingPanels}
        onClick={onTogglePanels}
        className={`${ROUND} left-4 ${showingPanels ? "!bg-fg !text-bg" : ""}`}
      >
        <Home size={22} />
      </button>
      <button
        type="button"
        aria-label="New chat"
        title="New chat"
        onClick={() => {
          chat.newSession();
          groups.closeGroup();
          goChat({});
        }}
        className={`${ROUND} left-[72px]`}
      >
        <SquarePen size={19} />
      </button>

      <div
        role="tablist"
        aria-label="View"
        className="glass absolute top-[18px] left-1/2 z-[6] flex h-12 -translate-x-1/2 gap-0.5 rounded-full p-[3px]"
      >
        {(
          [
            [
              "chat",
              "Chat",
              () => goChat({ session: chat.activeSessionId, group: groups.activeGroupId }),
            ],
            ["projects", "Projects", () => goProjects()],
          ] as const
        ).map(([id, label, go]) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={view === id}
            onClick={go}
            className={`rounded-full px-5 text-base transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 ${
              view === id ? "bg-fg font-medium text-bg" : "text-fg/65 hover:text-fg"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <button
        type="button"
        onClick={openSearch}
        aria-label="Search"
        className="glass absolute top-[18px] right-[76px] z-[6] flex h-12 items-center gap-2 rounded-full px-4 text-base text-fg/70 transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 sm:px-5"
      >
        <Search size={17} strokeWidth={2.4} />
        <span className="hidden sm:inline">Search</span>
        <kbd className="hidden font-mono text-2xs text-subtle lg:inline">⌘K</kbd>
      </button>
      <button
        type="button"
        onClick={() => openAccount()}
        aria-label={`Account${name ? `: ${name}` : ""}`}
        className="absolute top-[18px] right-4 z-[6] flex size-12 items-center justify-center rounded-full bg-accent text-xl font-medium text-accent-fg transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      >
        {initialOf(name, APP_NAME[0])}
      </button>
    </nav>
  );
}
