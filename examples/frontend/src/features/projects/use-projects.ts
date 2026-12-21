import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { keys } from "@/lib/query";
import type { Project, ProjectDetail } from "@/lib/types";

export function useProjects() {
  return useQuery({
    queryKey: keys.projects,
    queryFn: async () => (await api.listProjects()) as Project[],
  });
}

export function useProject(projectId: string | undefined) {
  return useQuery({
    queryKey: keys.project(projectId ?? ""),
    queryFn: async () => (await api.getProject(projectId!)) as ProjectDetail,
    enabled: !!projectId,
    retry: false, // a 404 means "no such project": show that, don't retry it
  });
}

export function useCreateProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: { name: string; description?: string; instructions?: string }) =>
      api.createProject(p) as Promise<Project>,
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.projects }),
  });
}

export function useUpdateProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      projectId,
      ...patch
    }: {
      projectId: string;
      name?: string;
      description?: string;
      instructions?: string;
    }) => api.updateProject(projectId, patch) as Promise<Project>,
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.projects }),
  });
}

export function useDeleteProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, deleteChats }: { projectId: string; deleteChats: boolean }) =>
      api.deleteProject(projectId, deleteChats ? "delete" : "keep"),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.projects });
      qc.invalidateQueries({ queryKey: keys.sessions });
    },
  });
}
