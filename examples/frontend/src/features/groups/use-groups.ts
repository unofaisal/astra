import { createContext, useCallback, useContext, useEffect, useReducer, useRef } from "react";
import { api, apiErrorText, streamGroup, type StreamEvent } from "@/lib/api";
import { USER_AUTHOR } from "@/features/groups/group-util";
import type { AgentFields, AgentSpec, GroupDetail, GroupMessage, GroupSummary } from "@/lib/types";

/**
 * Group chat state. Deliberately separate from use-chat.ts: that reducer
 * assumes ONE assistant per transcript (segments, regenerate, clarification
 * pause/resume), which is exactly what a group is not.
 *
 * Reliability rules this hook follows:
 *  - The stored transcript (GET /groups/:id) is the source of truth. The
 *    stream is only the live view of it: every finished run is followed by a
 *    refetch that replaces whatever the stream showed.
 *  - A speaker's turn arrives whole (turn_start → turn_end); there is no
 *    token streaming, so "speaking" is just who we are waiting on.
 *  - Events for a group the user has navigated away from are ignored (the
 *    server run continues; opening the group again shows the stored state).
 */

export type Notice = {
  kind: "error" | "info";
  text: string;
  /** Shown as a Retry button: the message that did not get stored. */
  retryText?: string;
  /** Shown as a button that opens the members dialog. */
  action?: "members";
};

type State = {
  available: boolean; // false when the backend predates /groups
  groups: GroupSummary[];
  groupsLoading: boolean;
  activeGroupId: string | null;
  active: GroupDetail | null;
  activeLoading: boolean;
  sendingIds: string[];
  speaking: string | null; // who we are waiting on, for the active group
  notice: Notice | null;
  agents: AgentSpec[];
  agentsLoading: boolean;
  tools: string[];
};

const initialState: State = {
  available: true,
  groups: [],
  groupsLoading: true,
  activeGroupId: null,
  active: null,
  activeLoading: false,
  sendingIds: [],
  speaking: null,
  notice: null,
  agents: [],
  agentsLoading: true,
  tools: [],
};

type Action =
  | { type: "GROUPS_LOADED"; groups: GroupSummary[]; available: boolean }
  | { type: "AGENTS_LOADED"; agents: AgentSpec[] }
  | { type: "TOOLS_LOADED"; tools: string[] }
  | { type: "GROUP_OPENING"; groupId: string }
  | { type: "GROUP_LOADED"; detail: GroupDetail }
  | { type: "GROUP_REFRESHED"; detail: GroupDetail }
  | { type: "GROUP_CLOSED" }
  | { type: "GROUP_REMOVED"; groupId: string }
  | { type: "USER_MESSAGE_ADDED"; groupId: string; message: GroupMessage }
  | { type: "SEND_STARTED"; groupId: string }
  | { type: "SEND_FINISHED"; groupId: string }
  | { type: "TURN_STARTED"; groupId: string; speaker: string }
  | { type: "TURN_ENDED"; groupId: string; message: GroupMessage }
  | { type: "NOTICE"; notice: Notice | null };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "GROUPS_LOADED":
      return { ...state, groups: action.groups, groupsLoading: false, available: action.available };
    case "AGENTS_LOADED":
      return { ...state, agents: action.agents, agentsLoading: false };
    case "TOOLS_LOADED":
      return { ...state, tools: action.tools };
    case "GROUP_OPENING":
      return {
        ...state,
        activeGroupId: action.groupId,
        active: null,
        activeLoading: true,
        speaking: null,
        notice: null,
      };
    case "GROUP_LOADED":
      if (state.activeGroupId !== action.detail.group_id) return state;
      return { ...state, active: action.detail, activeLoading: false };
    case "GROUP_REFRESHED":
      if (state.activeGroupId !== action.detail.group_id) return state;
      return { ...state, active: action.detail, activeLoading: false };
    case "GROUP_CLOSED":
      return {
        ...state,
        activeGroupId: null,
        active: null,
        activeLoading: false,
        speaking: null,
        notice: null,
      };
    case "GROUP_REMOVED":
      return {
        ...state,
        groups: state.groups.filter((g) => g.group_id !== action.groupId),
        sendingIds: state.sendingIds.filter((id) => id !== action.groupId),
        ...(state.activeGroupId === action.groupId
          ? {
              activeGroupId: null,
              active: null,
              activeLoading: false,
              speaking: null,
              notice: null,
            }
          : {}),
      };
    case "USER_MESSAGE_ADDED":
      if (!state.active || state.active.group_id !== action.groupId) return state;
      return {
        ...state,
        notice: null,
        active: { ...state.active, messages: [...state.active.messages, action.message] },
      };
    case "SEND_STARTED":
      return {
        ...state,
        sendingIds: [...state.sendingIds.filter((i) => i !== action.groupId), action.groupId],
      };
    case "SEND_FINISHED":
      return {
        ...state,
        sendingIds: state.sendingIds.filter((i) => i !== action.groupId),
        speaking: state.activeGroupId === action.groupId ? null : state.speaking,
      };
    case "TURN_STARTED":
      if (state.activeGroupId !== action.groupId) return state;
      return { ...state, speaking: action.speaker };
    case "TURN_ENDED": {
      if (!state.active || state.active.group_id !== action.groupId) return state;
      const already = state.active.messages.some((m) => m.message_id === action.message.message_id);
      return {
        ...state,
        speaking: null,
        active: already
          ? state.active
          : { ...state.active, messages: [...state.active.messages, action.message] },
      };
    }
    case "NOTICE":
      return { ...state, notice: action.notice };
    default:
      return state;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function resultNotice(status: string, error: string | undefined): Notice | null {
  switch (status) {
    case "done":
      return null;
    case "busy":
      return {
        kind: "error",
        text: "Another message is still running in this group. Try again in a moment.",
      };
    case "max_rounds":
      return { kind: "info", text: "This group reached its round limit and won't reply any more." };
    case "terminated":
    case "stopped":
      return { kind: "info", text: `The group stopped (${status}).` };
    case "error":
      return { kind: "error", text: error || "The run failed." };
    default:
      return { kind: "info", text: `The run ended: ${status}.` };
  }
}

export function useGroups() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const aborts = useRef(new Map<string, AbortController>());

  // ── lists ────────────────────────────────────────────────────────
  const refreshGroups = useCallback(async () => {
    try {
      const groups = (await api.listGroups({ limit: 100 })) as GroupSummary[];
      dispatch({ type: "GROUPS_LOADED", groups, available: true });
    } catch (err) {
      // An older backend has no /groups: hide the feature instead of
      // showing an error on every page load.
      const missing =
        apiErrorText(err).includes("Not Found") || String(err).startsWith("Error: 404");
      dispatch({ type: "GROUPS_LOADED", groups: [], available: !missing });
    }
  }, []);

  const refreshAgents = useCallback(async () => {
    try {
      const agents = (await api.listAgents()) as AgentSpec[];
      dispatch({ type: "AGENTS_LOADED", agents });
    } catch {
      dispatch({ type: "AGENTS_LOADED", agents: [] });
    }
  }, []);

  const refreshTools = useCallback(async () => {
    try {
      const tools = (await api.listTools()) as string[];
      dispatch({ type: "TOOLS_LOADED", tools });
    } catch {
      /* keep the last known list */
    }
  }, []);

  useEffect(() => {
    refreshGroups();
    refreshAgents();
    refreshTools();
  }, [refreshGroups, refreshAgents, refreshTools]);

  // ── opening / closing ────────────────────────────────────────────
  const openGroup = useCallback(
    async (groupId: string) => {
      dispatch({ type: "GROUP_OPENING", groupId });
      try {
        const detail = (await api.getGroup(groupId)) as GroupDetail;
        dispatch({ type: "GROUP_LOADED", detail });
      } catch (err) {
        if (stateRef.current.activeGroupId === groupId) dispatch({ type: "GROUP_CLOSED" });
        refreshGroups();
        throw err;
      }
    },
    [refreshGroups],
  );

  const closeGroup = useCallback(() => {
    if (stateRef.current.activeGroupId) dispatch({ type: "GROUP_CLOSED" });
  }, []);

  /** Replace the displayed transcript with the stored one. */
  const reconcile = useCallback(async (groupId: string): Promise<GroupDetail | null> => {
    try {
      const detail = (await api.getGroup(groupId)) as GroupDetail;
      dispatch({ type: "GROUP_REFRESHED", detail });
      return detail;
    } catch {
      return null;
    }
  }, []);

  // ── sending ──────────────────────────────────────────────────────
  const sendMessage = useCallback(
    (text: string) => {
      const s = stateRef.current;
      const groupId = s.activeGroupId;
      const trimmed = text.trim();
      if (!groupId || !s.active || !trimmed || s.sendingIds.includes(groupId)) return;

      const storedBefore = s.active.messages.filter(
        (m) => !m.message_id.startsWith("local-"),
      ).length;
      dispatch({
        type: "USER_MESSAGE_ADDED",
        groupId,
        message: {
          message_id: `local-${Date.now()}`,
          author: USER_AUTHOR,
          content: trimmed,
          tool_calls: [],
          round: 0,
          timestamp: Date.now() / 1000,
          input_tokens: 0,
          output_tokens: 0,
          estimated_cost: 0,
          mentions: [],
        },
      });
      dispatch({ type: "SEND_STARTED", groupId });

      const onEvent = (event: StreamEvent) => {
        const isActive = () => stateRef.current.activeGroupId === groupId;
        switch (event.type) {
          case "turn_start":
            if (isActive())
              dispatch({ type: "TURN_STARTED", groupId, speaker: String(event.data.speaker) });
            break;
          case "turn_end":
            if (isActive()) {
              dispatch({
                type: "TURN_ENDED",
                groupId,
                message: event.data.message as GroupMessage,
              });
            }
            break;
          case "result": {
            aborts.current.delete(groupId);
            dispatch({ type: "SEND_FINISHED", groupId });
            const status = String(event.data.status ?? "done");
            const error = event.data.error ? String(event.data.error) : undefined;
            const httpStatus =
              typeof event.data.http_status === "number" ? event.data.http_status : null;
            void (async () => {
              refreshGroups();
              if (!isActive()) return;
              const stored = await reconcile(groupId);
              // Did the user's message make it into the stored transcript?
              // If not (e.g. a member was deleted → 409 before the run), put
              // it back within reach instead of silently losing it.
              const notSent = stored !== null && stored.messages.length <= storedBefore;
              const notice = resultNotice(status, error);
              if (notSent) {
                dispatch({
                  type: "NOTICE",
                  notice: {
                    kind: "error",
                    text: `Message not sent. ${error || "The group could not run."}`,
                    retryText: trimmed,
                    action:
                      httpStatus === 409 && /agent '/.test(error || "") ? "members" : undefined,
                  },
                });
              } else if (notice && isActive()) {
                dispatch({ type: "NOTICE", notice });
              }
            })();
            break;
          }
          default:
            break;
        }
      };

      aborts.current.set(groupId, streamGroup(groupId, trimmed, onEvent));
    },
    [reconcile, refreshGroups],
  );

  /** There is no server-side stop for groups: aborting the request makes
   * the backend cancel the run. Replies already delivered are kept. */
  const stop = useCallback(async () => {
    const groupId = stateRef.current.activeGroupId;
    if (!groupId) return;
    aborts.current.get(groupId)?.abort();
    aborts.current.delete(groupId);
    dispatch({ type: "SEND_FINISHED", groupId });
    dispatch({
      type: "NOTICE",
      notice: { kind: "info", text: "Stopped. Replies already delivered are kept." },
    });
    await sleep(500); // let the cancelled run settle before reading the stored state
    await reconcile(groupId);
    refreshGroups();
  }, [reconcile, refreshGroups]);

  const dismissNotice = useCallback(() => dispatch({ type: "NOTICE", notice: null }), []);

  // ── group CRUD ───────────────────────────────────────────────────
  const createGroup = useCallback(
    async (participants: string[], title: string) => {
      const detail = (await api.createGroup({
        participants,
        title: title.trim() || null,
      })) as GroupDetail;
      dispatch({ type: "GROUP_OPENING", groupId: detail.group_id });
      dispatch({ type: "GROUP_LOADED", detail });
      await refreshGroups();
      return detail;
    },
    [refreshGroups],
  );

  const updateGroup = useCallback(
    async (groupId: string, patch: { title?: string; participants?: string[] }) => {
      const detail = (await api.updateGroup(groupId, patch)) as GroupDetail;
      dispatch({ type: "GROUP_REFRESHED", detail });
      dispatch({ type: "NOTICE", notice: null });
      await refreshGroups();
      return detail;
    },
    [refreshGroups],
  );

  const deleteGroup = useCallback(async (groupId: string) => {
    aborts.current.get(groupId)?.abort();
    aborts.current.delete(groupId);
    await api.deleteGroup(groupId);
    dispatch({ type: "GROUP_REMOVED", groupId });
  }, []);

  // ── agent directory CRUD (callers show the thrown error inline) ──
  const createAgent = useCallback(
    async (name: string, fields: AgentFields) => {
      await api.createAgent({ name, ...fields });
      await refreshAgents();
    },
    [refreshAgents],
  );

  const updateAgent = useCallback(
    async (name: string, fields: AgentFields) => {
      await api.updateAgent(name, fields);
      await refreshAgents();
    },
    [refreshAgents],
  );

  const deleteAgent = useCallback(
    async (name: string, force = false) => {
      await api.deleteAgent(name, force);
      await Promise.all([refreshAgents(), refreshGroups()]);
    },
    [refreshAgents, refreshGroups],
  );

  return {
    ...state,
    refreshGroups,
    refreshAgents,
    refreshTools,
    openGroup,
    closeGroup,
    sendMessage,
    stop,
    dismissNotice,
    createGroup,
    updateGroup,
    deleteGroup,
    createAgent,
    updateAgent,
    deleteAgent,
  };
}

export type GroupsApi = ReturnType<typeof useGroups>;

export const GroupsContext = createContext<GroupsApi | null>(null);

export function useGroupsContext() {
  const ctx = useContext(GroupsContext);
  if (!ctx) throw new Error("useGroupsContext must be used inside GroupsContext.Provider");
  return ctx;
}
