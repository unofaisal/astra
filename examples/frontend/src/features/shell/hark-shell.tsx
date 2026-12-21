import { Suspense, lazy, useCallback, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Navigate, Route, Routes } from "react-router-dom";
import { useUi } from "@/app/ui-store";
import { Inspector } from "@/features/chat/components/inspector";
import { ChatView } from "@/features/chat/chat-view";
import { ChatContext, useChat } from "@/features/chat/use-chat";
import { GroupDialog } from "@/features/groups/group-dialog";
import { GroupView } from "@/features/groups/group-view";
import { GroupsContext, useGroups, useGroupsContext } from "@/features/groups/use-groups";
import { useAppLocation } from "@/features/location/use-app-location";
import { Clock } from "@/features/panels/clock";
import { usePanels } from "@/features/panels/panel-store";
import { SidePanels } from "@/features/panels/side-panels";
import { ChatUiHost } from "@/features/ui/ui-host";
import { ProjectDialog } from "@/features/projects/project-dialog";
import { SearchOverlay } from "@/features/search/search-overlay";
import { Sky } from "@/features/sky/sky";
import { useSkyPalette } from "@/features/sky/use-sky";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { useMedia } from "@/lib/utils";
import { TopNav } from "./top-nav";
import { useChatSync } from "./use-chat-sync";
import { useShortcuts } from "./use-shortcuts";

// Loaded on first use: settings (agents, MCP, usage…) and the projects pages
// are not needed to start chatting, so they stay out of the first download.
const AccountSheet = lazy(() =>
  import("@/features/account/account-sheet").then((m) => ({ default: m.AccountSheet })),
);
const ProjectsView = lazy(() =>
  import("@/features/projects/projects-view").then((m) => ({ default: m.ProjectsView })),
);

const SIDE_WIDTH = 388;
const SIDE_GUTTER = 16;

/** Chat or group chat, whichever the URL names. */
function Conversation() {
  const groups = useGroupsContext();
  return groups.activeGroupId ? <GroupView /> : <ChatView />;
}

function Body() {
  useChatSync();
  useShortcuts();
  const { view } = useAppLocation();
  const groups = useGroupsContext();
  const panelsOpen = usePanels((s) => s.open);
  const setPanelsOpen = usePanels((s) => s.setOpen);
  const inspectorOpen = useUi((s) => s.inspectorOpen);
  const accountOpen = useUi((s) => s.accountOpen);
  const setInspectorOpen = useUi((s) => s.setInspectorOpen);
  const palette = useSkyPalette();
  const wide = useMedia("(min-width: 900px)");

  const inChat = view === "chat";
  const showSide = inChat && panelsOpen && wide;
  const showInspector = inspectorOpen && inChat && !groups.activeGroupId && wide;
  // Wide screens: panels sit beside the chat. Narrow: they slide in as a drawer.
  const [drawer, setDrawer] = useState(false);
  const toggle = useCallback(() => {
    if (wide) setPanelsOpen(!panelsOpen);
    else setDrawer((d) => !d);
  }, [wide, panelsOpen, setPanelsOpen]);
  const panelsShown = wide ? showSide : drawer;

  return (
    <div className="fixed inset-0 overflow-hidden bg-bg text-fg">
      <a
        href="#conversation"
        className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-fg focus:px-3 focus:py-2 focus:text-bg"
      >
        Skip to the conversation
      </a>
      <Sky palette={palette} />
      <TopNav panelsShown={panelsShown} onTogglePanels={toggle} />

      {showSide ? (
        <aside
          aria-label="Home panels"
          className="absolute top-[88px] bottom-4 z-[2] flex flex-col overflow-y-auto"
          style={{ left: SIDE_GUTTER, width: SIDE_WIDTH, scrollbarWidth: "none" }}
        >
          <SidePanels />
        </aside>
      ) : (
        inChat && <Clock />
      )}

      {!wide && (
        <Sheet open={drawer} onOpenChange={setDrawer}>
          <SheetContent
            side="left"
            className="glass-strong w-[min(388px,92vw)] overflow-y-auto !bg-transparent p-3"
          >
            <DialogPrimitive.Title className="sr-only">Home panels</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              Weather, recent chats and connections.
            </DialogPrimitive.Description>
            <SidePanels />
          </SheetContent>
        </Sheet>
      )}

      <main
        id="conversation"
        tabIndex={-1}
        className="absolute inset-y-0 right-0 transition-[left] duration-300 ease-out motion-reduce:transition-none focus:outline-none"
        style={{ left: showSide ? SIDE_GUTTER * 2 + SIDE_WIDTH - 12 : 0 }}
      >
        <Suspense
          fallback={
            <div role="status" className="px-4 pt-28 text-center text-xs text-subtle">
              Loading…
            </div>
          }
        >
          <Routes>
            <Route path="/" element={<Conversation />} />
            <Route path="/projects" element={<ProjectsView />} />
            <Route path="/projects/:projectId" element={<ProjectsView />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>

      {showInspector && (
        <div className="absolute top-[76px] right-3 bottom-3 z-[4]">
          <Inspector onClose={() => setInspectorOpen(false)} />
        </div>
      )}

      <SearchOverlay />
      {accountOpen && (
        <Suspense fallback={null}>
          <AccountSheet />
        </Suspense>
      )}
      <GroupDialog />
      <ProjectDialog />
    </div>
  );
}

/** The whole signed-in interface: providers for the open chat and groups, then the layout. */
export function HarkShell() {
  const chat = useChat();
  const groups = useGroups();
  return (
    <ChatContext.Provider value={chat}>
      <GroupsContext.Provider value={groups}>
        <ChatUiHost>
          <Body />
        </ChatUiHost>
      </GroupsContext.Provider>
    </ChatContext.Provider>
  );
}
