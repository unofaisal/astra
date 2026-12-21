import { useState, type ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  ArrowLeft,
  BarChart3,
  Bot,
  ChevronRight,
  Info,
  Palette,
  Plug,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useUi, type AccountView } from "@/app/ui-store";
import { APP_NAME } from "@/lib/brand";
import { BASE_URL } from "@/lib/api";
import { InlineRename } from "@/components/ui/inline-rename";
import { AgentsTab } from "@/features/agents/agents-tab";
import { McpTab } from "@/features/mcp/mcp-tab";
import { useMcpServers } from "@/features/mcp/use-mcp-servers";
import { AboutTab } from "@/features/settings/about-tab";
import { AppearanceTab } from "@/features/settings/appearance-tab";
import { AgentTab } from "@/features/settings/agent-tab";
import { GeneralTab } from "@/features/settings/general-tab";
import { useConfig } from "@/features/settings/use-config";
import { UsageTab } from "@/features/settings/usage-tab";
import { initialOf, useProfile } from "./profile-store";

const TITLES: Record<Exclude<AccountView, "root">, string> = {
  general: "Model & API",
  agent: "Agent tools",
  agents: "Agents",
  mcp: "Connections",
  usage: "Usage",
  appearance: "Appearance",
  about: "About",
};

function Row({
  icon,
  label,
  sub,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  sub?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 border-b border-fg/7 px-4 py-3.5 text-left text-[14.5px] text-fg transition-colors last:border-0 hover:bg-fg/8 focus-visible:bg-fg/8 focus-visible:outline-none"
    >
      <span className="text-muted">{icon}</span>
      <span className="min-w-0 flex-1">
        {label}
        {sub && <span className="block truncate text-xs text-muted">{sub}</span>}
      </span>
      <ChevronRight size={16} className="text-subtle" />
    </button>
  );
}

function Group({ children }: { children: ReactNode }) {
  return <div className="glass mb-3.5 overflow-hidden rounded-[18px]">{children}</div>;
}

function Root() {
  const go = useUi((s) => s.setAccountView);
  const { name, setName } = useProfile();
  const [editing, setEditing] = useState(false);
  const { data: config } = useConfig();
  const { data: mcp } = useMcpServers();
  const servers = mcp?.servers ?? [];
  const up = servers.filter((s) => s.status === "connected").length;

  return (
    <>
      <div className="mb-4 flex items-center gap-3">
        <span
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-lg font-medium text-accent-fg"
          aria-hidden
        >
          {initialOf(name, APP_NAME[0])}
        </span>
        <div className="min-w-0 flex-1">
          {editing ? (
            <InlineRename
              value={name}
              placeholder="Your name"
              label="Your name"
              onCancel={() => setEditing(false)}
              onSave={(n) => {
                setName(n);
                setEditing(false);
              }}
            />
          ) : (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="block max-w-full truncate text-left text-lg text-fg hover:underline"
              title="Edit your name"
            >
              {name || "Add your name"}
            </button>
          )}
          <small className="block truncate text-xs text-muted">
            {BASE_URL.replace(/^https?:\/\//, "")}
          </small>
        </div>
      </div>

      <Group>
        <Row
          icon={<SlidersHorizontal size={18} />}
          label="Model & API"
          sub={config ? `${config.provider} · ${config.model}` : undefined}
          onClick={() => go("general")}
        />
        <Row
          icon={<BarChart3 size={18} />}
          label="Usage"
          sub="Tokens and cost"
          onClick={() => go("usage")}
        />
      </Group>
      <Group>
        <Row
          icon={<Bot size={18} />}
          label="Agents"
          sub="Reusable participants for group chats"
          onClick={() => go("agents")}
        />
        <Row
          icon={<Plug size={18} />}
          label="Connections"
          sub={servers.length ? `${up} of ${servers.length} connected` : "Tool servers (MCP)"}
          onClick={() => go("mcp")}
        />
      </Group>
      <Group>
        <Row
          icon={<Plug size={18} />}
          label="Agent tools"
          sub="Commands, browser and remote desktop"
          onClick={() => go("agent")}
        />
        <Row
          icon={<Palette size={18} />}
          label="Appearance"
          sub="Panels, sky, reasoning and tool traces"
          onClick={() => go("appearance")}
        />
        <Row
          icon={<Info size={18} />}
          label="About"
          sub="Backend and version"
          onClick={() => go("about")}
        />
      </Group>
    </>
  );
}

const WIDE: AccountView[] = ["agents", "mcp"];

/** Settings, in Hark's style: a blurred sheet with a list that opens one screen at a time. */
export function AccountSheet() {
  const open = useUi((s) => s.accountOpen);
  const view = useUi((s) => s.accountView);
  const setView = useUi((s) => s.setAccountView);
  const close = useUi((s) => s.closeAccount);
  const wide = WIDE.includes(view);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => !o && close()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-30 bg-[rgb(34_38_54/0.42)] backdrop-blur-[34px]" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          // Esc steps back from a screen to the list before it closes the sheet.
          onEscapeKeyDown={(e) => {
            if (view !== "root") {
              e.preventDefault();
              setView("root");
            }
          }}
          className="fixed inset-0 z-40 overflow-y-auto focus:outline-none"
        >
          <DialogPrimitive.Close asChild>
            <button
              type="button"
              aria-label="Close"
              className="fixed top-4 right-4 flex size-10 items-center justify-center rounded-full bg-fg/14 text-fg transition-colors hover:bg-fg/22 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <X size={18} />
            </button>
          </DialogPrimitive.Close>

          <div
            className={`mx-auto my-20 w-[calc(100%-2rem)] ${wide ? "max-w-[680px]" : "max-w-[512px]"}`}
          >
            {view === "root" ? (
              <>
                <DialogPrimitive.Title className="sr-only">Account</DialogPrimitive.Title>
                <Root />
              </>
            ) : (
              <>
                <div className="mb-4 flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setView("root")}
                    aria-label="Back"
                    className="flex size-9 items-center justify-center rounded-full text-fg hover:bg-fg/12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                  >
                    <ArrowLeft size={18} />
                  </button>
                  <DialogPrimitive.Title className="text-xl font-medium text-fg">
                    {TITLES[view]}
                  </DialogPrimitive.Title>
                </div>
                <div className="glass rounded-[22px] p-5">
                  {view === "general" && <GeneralTab />}
                  {view === "agents" && <AgentsTab />}
                  {view === "mcp" && <McpTab />}
                  {view === "usage" && <UsageTab />}
                  {view === "appearance" && <AppearanceTab />}
                  {view === "agent" && <AgentTab />}
                  {view === "about" && <AboutTab />}
                </div>
              </>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
