import { Plus } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AgentPanels } from "@/features/ui/agent-panels";
import { AttentionList } from "./attention-list";
import { PANEL_IDS, usePanels } from "./panel-store";
import { PANELS } from "./registry";

/** The home column: attention rows, then the panels in the person's order. */
export function SidePanels() {
  const order = usePanels((s) => s.order);
  const add = usePanels((s) => s.add);
  const missing = PANEL_IDS.filter((id) => !order.includes(id));

  return (
    <div className="flex flex-col gap-3">
      <AttentionList />
      {order.map((id) => {
        const { Component } = PANELS[id];
        return <Component key={id} />;
      })}
      <AgentPanels />
      <DropdownMenu>
        <DropdownMenuTrigger asChild disabled={missing.length === 0}>
          <button
            type="button"
            className="glass flex h-12 flex-none items-center justify-center gap-2 rounded-full text-[15px] text-fg transition-colors hover:bg-hover disabled:opacity-50"
          >
            <Plus size={18} />
            {missing.length === 0 ? "All panels added" : "Create a new panel"}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center" className="min-w-64">
          <DropdownMenuLabel>Add a panel</DropdownMenuLabel>
          {missing.map((id) => (
            <DropdownMenuItem key={id} onSelect={() => add(id)} className="items-start">
              <span className="mt-0.5">{PANELS[id].icon}</span>
              <span>
                <span className="block text-fg">{PANELS[id].title}</span>
                <span className="block text-2xs text-subtle">{PANELS[id].description}</span>
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
