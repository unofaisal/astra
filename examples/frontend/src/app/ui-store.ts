import { create } from "zustand";

/** Where the account sheet is: its root list, or one of its sub-screens. */
export type AccountView = "root" | "general" | "agents" | "mcp" | "usage" | "appearance" | "agent" | "about";

export type GroupDialogState = { mode: "create" } | { mode: "members"; groupId: string } | null;
export type ProjectDialogState = { mode: "create" } | { mode: "edit"; projectId: string } | null;

/**
 * Overlay and chrome state that several unrelated parts of the app need to
 * open or close (the nav opens search, a panel opens the account sheet to
 * the MCP screen, a notification opens a project dialog …). Durable
 * preferences live in their own persisted stores (see features/panels).
 */
type UiState = {
  searchOpen: boolean;
  accountOpen: boolean;
  accountView: AccountView;
  inspectorOpen: boolean;
  groupDialog: GroupDialogState;
  projectDialog: ProjectDialogState;

  openSearch: () => void;
  closeSearch: () => void;
  toggleSearch: () => void;
  openAccount: (view?: AccountView) => void;
  setAccountView: (view: AccountView) => void;
  closeAccount: () => void;
  setInspectorOpen: (v: boolean) => void;
  toggleInspector: () => void;
  openGroupDialog: (d: Exclude<GroupDialogState, null>) => void;
  closeGroupDialog: () => void;
  openProjectDialog: (d: Exclude<ProjectDialogState, null>) => void;
  closeProjectDialog: () => void;
};

export const useUi = create<UiState>((set, get) => ({
  searchOpen: false,
  accountOpen: false,
  accountView: "root",
  inspectorOpen: false,
  groupDialog: null,
  projectDialog: null,

  // Overlays are mutually exclusive: opening one closes the others.
  openSearch: () => set({ searchOpen: true, accountOpen: false }),
  closeSearch: () => set({ searchOpen: false }),
  toggleSearch: () => set((s) => ({ searchOpen: !s.searchOpen, accountOpen: false })),
  openAccount: (view = "root") => set({ accountOpen: true, accountView: view, searchOpen: false }),
  setAccountView: (accountView) => set({ accountView }),
  closeAccount: () => set({ accountOpen: false, accountView: "root" }),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  toggleInspector: () => set({ inspectorOpen: !get().inspectorOpen }),
  openGroupDialog: (groupDialog) => set({ groupDialog, searchOpen: false }),
  closeGroupDialog: () => set({ groupDialog: null }),
  openProjectDialog: (projectDialog) => set({ projectDialog, searchOpen: false }),
  closeProjectDialog: () => set({ projectDialog: null }),
}));
