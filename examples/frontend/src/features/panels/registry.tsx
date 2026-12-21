import type { ComponentType, ReactNode } from "react";
import { BarChart3, Cloud, MessageSquare, Plug, Users } from "lucide-react";
import { ConnectionsPanel } from "./connections-panel";
import { GroupsPanel } from "./groups-panel";
import type { PanelId } from "./panel-store";
import { RecentPanel } from "./recent-panel";
import { UsagePanel } from "./usage-panel";
import { WeatherPanel } from "./weather-panel";

export type PanelDefinition = {
  title: string;
  description: string;
  icon: ReactNode;
  Component: ComponentType;
};

/** Every panel the home column can show. Add one here and it appears in "Create a new panel". */
export const PANELS: Record<PanelId, PanelDefinition> = {
  weather: {
    title: "Weather",
    description: "Local weather; the sky follows it",
    icon: <Cloud size={16} />,
    Component: WeatherPanel,
  },
  recent: {
    title: "Recent chats",
    description: "Pick up where you left off",
    icon: <MessageSquare size={16} />,
    Component: RecentPanel,
  },
  groups: {
    title: "Group chats",
    description: "Several agents in one thread",
    icon: <Users size={16} />,
    Component: GroupsPanel,
  },
  connections: {
    title: "Connections",
    description: "Tool servers your agents use",
    icon: <Plug size={16} />,
    Component: ConnectionsPanel,
  },
  usage: {
    title: "Usage",
    description: "Tokens and cost this week",
    icon: <BarChart3 size={16} />,
    Component: UsagePanel,
  },
};
