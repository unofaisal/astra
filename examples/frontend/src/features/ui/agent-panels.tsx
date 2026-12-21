import { useEffect } from "react";
import { Trash2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { api, apiErrorText } from "@/lib/api";
import { keys } from "@/lib/query";
import { PanelView } from "@/features/ui/panel";
import { PANELS_CHANGED } from "@/features/ui/panel-events";
import { sanitizePanel, type PanelSpec } from "@/features/ui/spec";

/** Panels the agent created and keeps up to date (insights, trackers, digests), under the built-in ones. */
export function AgentPanels() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: keys.panels,
    queryFn: async () => {
      const raw = (await api.listPanels()) as { panels?: unknown[] };
      return (raw.panels ?? []).flatMap((p) => sanitizePanel(p) ?? []);
    },
    refetchInterval: 30_000,
    retry: false,
  });
  useEffect(() => {
    const again = () => void qc.invalidateQueries({ queryKey: keys.panels });
    window.addEventListener(PANELS_CHANGED, again);
    return () => window.removeEventListener(PANELS_CHANGED, again);
  }, [qc]);
  const remove = useMutation({
    mutationFn: (id: string) => api.deletePanel(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.panels }),
    onError: (e) => toast.error(apiErrorText(e)),
  });
  const panels: PanelSpec[] = q.data ?? [];
  return (
    <>
      {panels.map((p) => (
        <PanelView
          key={p.id}
          spec={p}
          extraMenu={
            <DropdownMenuItem
              onSelect={() => remove.mutate(p.id)}
              className="text-danger focus:text-danger"
            >
              <Trash2 size={14} />
              Remove panel
            </DropdownMenuItem>
          }
        />
      ))}
    </>
  );
}
