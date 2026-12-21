import { createContext, useCallback, useContext, useReducer, useRef } from "react";
import { api, streamChat, streamRegenerate, streamResume, type StreamEvent, type UploadedFile } from "@/lib/api";
import { sessionToTurns } from "@/features/chat/transform";
import { appendSegmentEvent } from "@/features/chat/segments";
import { parseBrowserFrame, useBrowserFrames } from "@/features/browser/browser-store";
import { PANELS_CHANGED } from "@/features/ui/panel-events";
import type { ChatState, Clarification, SessionSummary, Turn } from "@/lib/types";

const initialState: ChatState = {
  activeSessionId: null,
  activeProjectId: null,
  activeTitle: null,
  draftProjectId: null,
  turns: [],
  isStreaming: false,
  pendingClarification: null,
  error: null,
  loadingSession: false,
};

type Action =
  | { type: "SESSION_LOADING"; sessionId: string }
  | {
      type: "SESSION_SELECTED";
      sessionId: string;
      turns: Turn[];
      pendingClarification: Clarification | null;
      projectId: string | null;
      title: string | null;
    }
  | {
      type: "SESSION_REFRESHED";
      sessionId: string;
      turns: Turn[];
      pendingClarification: Clarification | null;
      projectId: string | null;
      title: string | null;
    }
  | { type: "SESSION_ANNOUNCED"; sessionId: string }
  | { type: "SESSION_META"; sessionId: string; title?: string | null; projectId?: string | null }
  | { type: "NEW_SESSION"; projectId: string | null }
  | { type: "USER_TURN_ADDED"; turn: Turn }
  | { type: "ASSISTANT_TURN_STARTED"; turn: Turn }
  | { type: "TOKEN_APPENDED"; delta: string }
  | { type: "REASONING_APPENDED"; delta: string }
  | { type: "TOOL_START"; callId: string; toolName: string; args: unknown }
  | {
      type: "TOOL_RESULT";
      callId: string;
      isError: boolean;
      result: unknown;
      error?: string;
      elapsedMs?: number;
    }
  | {
      type: "CLARIFICATION_REQUESTED";
      clarificationId: string;
      question: string;
      options: string[];
      allowFreeText: boolean;
    }
  | { type: "CLARIFICATION_ANSWERED"; answer: string }
  | { type: "STREAM_FINISHED"; sessionId?: string; status?: string; error?: string }
  | { type: "REGENERATE_START" }
  | { type: "STOP_REQUESTED" }
  | { type: "ERROR"; error: string }
  | { type: "SESSION_GONE"; sessionId: string };

function mapLastAssistant(turns: Turn[], fn: (t: Turn) => Turn) {
  const idx = [...turns].reverse().findIndex((t) => t.role === "assistant");
  if (idx === -1) return turns;
  const realIdx = turns.length - 1 - idx;
  return turns.map((t, i) => (i === realIdx ? fn(t) : t));
}

// Unlike mapLastAssistant, CLARIFICATION_ANSWERED (below) scans EVERY
// assistant turn — needed because by the time the clarification is
// answered a NEW (blank, streaming) assistant turn has already been
// appended for the follow-up reply, so the paused tool call is no
// longer in the "last" assistant turn.

function dropLastAssistantTurn(turns: Turn[]) {
  // Mirrors the backend's Conversation.truncate_last_assistant_turn():
  // a single response can span multiple assistant rows (multi-round
  // tool-calling), so drop the WHOLE trailing run of assistant turns,
  // not just the final one — otherwise earlier rounds of the response
  // being regenerated get left behind, stitched onto the new one.
  let cut = turns.length;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === "assistant") cut = i;
    else break;
  }
  return turns.slice(0, cut);
}

function blankAssistantTurn(): Turn {
  return {
    id: `pending-${Date.now()}`,
    role: "assistant",
    content: "",
    reasoning: "",
    toolCalls: [],
    segments: [],
    streaming: true,
  };
}

function reducer(state: ChatState, action: Action): ChatState {
  switch (action.type) {
    case "SESSION_LOADING":
      return {
        ...state,
        activeSessionId: action.sessionId,
        activeProjectId: null,
        activeTitle: null,
        draftProjectId: null,
        turns: [],
        pendingClarification: null,
        isStreaming: false,
        loadingSession: true,
        error: null,
      };
    case "SESSION_SELECTED":
      if (state.activeSessionId !== action.sessionId) return state; // the person moved on while it loaded
      return {
        ...state,
        turns: action.turns,
        pendingClarification: action.pendingClarification,
        activeProjectId: action.projectId,
        activeTitle: action.title,
        loadingSession: false,
        error: null,
      };
    case "SESSION_REFRESHED":
      // The stored transcript replaces what the stream showed (after a reply we
      // only half-watched). Never touch a reply that is still arriving.
      if (state.activeSessionId !== action.sessionId || state.isStreaming) return state;
      return {
        ...state,
        turns: action.turns,
        pendingClarification: action.pendingClarification,
        activeProjectId: action.projectId,
        activeTitle: action.title,
      };
    case "SESSION_ANNOUNCED":
      // A brand-new chat learned its id: it becomes the active chat in place.
      return state.activeSessionId === null
        ? {
            ...state,
            activeSessionId: action.sessionId,
            activeProjectId: state.draftProjectId,
            draftProjectId: null,
          }
        : state;
    case "SESSION_META":
      if (state.activeSessionId !== action.sessionId) return state;
      return {
        ...state,
        ...("title" in action ? { activeTitle: action.title ?? null } : {}),
        ...("projectId" in action ? { activeProjectId: action.projectId ?? null } : {}),
      };
    case "NEW_SESSION":
      return {
        ...state,
        activeSessionId: null,
        activeProjectId: null,
        activeTitle: null,
        draftProjectId: action.projectId,
        turns: [],
        pendingClarification: null,
        isStreaming: false,
        loadingSession: false,
        error: null,
      };
    case "USER_TURN_ADDED":
      return { ...state, turns: [...state.turns, action.turn], error: null };
    case "ASSISTANT_TURN_STARTED":
      return { ...state, turns: [...state.turns, action.turn], isStreaming: true };
    case "TOKEN_APPENDED":
      return {
        ...state,
        turns: mapLastAssistant(state.turns, (t) => ({
          ...t,
          content: t.content + action.delta,
          segments: appendSegmentEvent(t.segments || [], { kind: "text", text: action.delta }),
        })),
      };
    case "REASONING_APPENDED":
      return {
        ...state,
        turns: mapLastAssistant(state.turns, (t) => ({
          ...t,
          reasoning: (t.reasoning || "") + action.delta,
          segments: appendSegmentEvent(t.segments || [], { kind: "thought", text: action.delta }),
        })),
      };
    case "TOOL_START":
      return {
        ...state,
        turns: mapLastAssistant(state.turns, (t) => {
          const call = {
            callId: action.callId,
            toolName: action.toolName,
            args: action.args,
            status: "running" as const,
          };
          return {
            ...t,
            toolCalls: [...t.toolCalls, call],
            segments: appendSegmentEvent(t.segments || [], { kind: "toolStart", call }),
          };
        }),
      };
    case "TOOL_RESULT":
      return {
        ...state,
        turns: mapLastAssistant(state.turns, (t) => {
          const patch = {
            status: action.isError ? ("error" as const) : ("success" as const),
            result: action.result,
            error: action.error,
            elapsedMs: action.elapsedMs,
          };
          return {
            ...t,
            toolCalls: t.toolCalls.map((tc) =>
              tc.callId === action.callId ? { ...tc, ...patch } : tc,
            ),
            segments: appendSegmentEvent(t.segments || [], {
              kind: "toolUpdate",
              callId: action.callId,
              patch,
            }),
          };
        }),
      };
    case "CLARIFICATION_REQUESTED":
      return {
        ...state,
        pendingClarification: {
          clarificationId: action.clarificationId,
          question: action.question,
          options: action.options || [],
          allowFreeText: action.allowFreeText,
        },
        // The request_clarification tool call itself never gets a
        // tool_result event (the backend pauses the run instead of
        // completing it) — without this, that tool call's status would
        // stay "running" forever, showing a spinner that never resolves
        // even after the clarification is answered and the conversation
        // moves on.
        turns: mapLastAssistant(state.turns, (t) => {
          const runningCall = t.toolCalls.find((tc) => tc.status === "running");
          const segments = runningCall
            ? appendSegmentEvent(t.segments || [], {
                kind: "toolUpdate",
                callId: runningCall.callId,
                patch: { status: "awaiting_clarification" },
              })
            : t.segments;
          return {
            ...t,
            toolCalls: t.toolCalls.map((tc) =>
              tc.status === "running" ? { ...tc, status: "awaiting_clarification" } : tc,
            ),
            segments,
          };
        }),
      };
    case "CLARIFICATION_ANSWERED": {
      const patch = { status: "success" as const, result: `User answered: ${action.answer}` };
      let matched = false;
      const turns = state.turns.map((t) => {
        if (matched || t.role !== "assistant") return t;
        const target = t.toolCalls.find((tc) => tc.status === "awaiting_clarification");
        if (!target) return t;
        matched = true;
        return {
          ...t,
          toolCalls: t.toolCalls.map((tc) =>
            tc.callId === target.callId ? { ...tc, ...patch } : tc,
          ),
          segments: appendSegmentEvent(t.segments || [], {
            kind: "toolUpdate",
            callId: target.callId,
            patch,
          }),
        };
      });
      return { ...state, pendingClarification: null, error: null, turns };
    }
    case "STREAM_FINISHED": {
      const turns = mapLastAssistant(state.turns, (t) => ({ ...t, streaming: false }));
      return {
        ...state,
        turns,
        isStreaming: false,
        activeSessionId: action.sessionId || state.activeSessionId,
        error: action.status === "error" ? action.error || "Stream failed" : null,
        pendingClarification:
          action.status === "clarification_pending" ? state.pendingClarification : null,
      };
    }
    case "REGENERATE_START":
      return {
        ...state,
        turns: dropLastAssistantTurn(state.turns),
        isStreaming: true,
        error: null,
      };
    case "STOP_REQUESTED":
      return { ...state, isStreaming: false };
    case "ERROR":
      return { ...state, error: action.error, isStreaming: false };
    case "SESSION_GONE":
      return state.activeSessionId === action.sessionId
        ? {
            ...state,
            activeSessionId: null,
            activeProjectId: null,
            activeTitle: null,
            turns: [],
            pendingClarification: null,
            isStreaming: false,
            loadingSession: false,
          }
        : state;
    default:
      return state;
  }
}

type Stream = {
  sessionId: string | null; // learned from the "session" event (or known up front)
  controller: AbortController | null;
  /** Events were dropped (the person looked at another chat); reconcile at the end. */
  missed: boolean;
};

function pausedClarification(turns: Turn[]): Clarification | null {
  const lastAssistant = [...turns].reverse().find((t) => t.role === "assistant");
  const paused = lastAssistant?.toolCalls.find((tc) => tc.status === "awaiting_clarification");
  if (!paused) return null;
  const args = paused.args as { question?: string; options?: string[]; allow_free_text?: boolean };
  return {
    clarificationId: paused.clarificationId || "",
    question: args?.question || "",
    options: args?.options || [],
    allowFreeText: args?.allow_free_text ?? true,
  };
}

/**
 * The state of the chat on screen, and the actions that change it.
 *
 * It does not own the list of chats (that is server state; see
 * features/sessions). `onSessionsChanged` tells the owner of that list when
 * a run has changed something.
 *
 * Streams are tracked individually: a reply keeps running on the server even
 * when the person navigates to another chat. Its events are simply not shown
 * (`missed`), and when it finishes the stored transcript is fetched and
 * replaces whatever was on screen, so what you see is always what was saved.
 */
export function useChat({ onSessionsChanged }: { onSessionsChanged?: () => void } = {}) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const streams = useRef(new Set<Stream>());
  const foreground = useRef<Stream | null>(null);
  const changedRef = useRef(onSessionsChanged);
  changedRef.current = onSessionsChanged;

  /** The person is looking elsewhere: a still-running reply goes to the background. */
  const leaveChat = useCallback(() => {
    if (foreground.current) {
      foreground.current.missed = true;
      foreground.current = null;
    }
  }, []);

  const loadStored = useCallback(async (sessionId: string) => {
    const session = (await api.getSession(sessionId)) as SessionSummary & {
      project_id?: string | null;
    };
    const turns = sessionToTurns(session);
    return {
      turns,
      pendingClarification: pausedClarification(turns),
      projectId: session.project_id ?? null,
      title: session.title || null,
    };
  }, []);

  const selectSession = useCallback(
    async (sessionId: string) => {
      leaveChat();
      dispatch({ type: "SESSION_LOADING", sessionId });
      try {
        const stored = await loadStored(sessionId);
        dispatch({ type: "SESSION_SELECTED", sessionId, ...stored });
        // Still replying in the background? Watch it again from here.
        const running = [...streams.current].find((s) => s.sessionId === sessionId);
        if (running && stateRef.current.activeSessionId === sessionId) {
          running.missed = true;
          foreground.current = running;
          dispatch({ type: "ASSISTANT_TURN_STARTED", turn: blankAssistantTurn() });
        }
      } catch (err) {
        dispatch({ type: "SESSION_GONE", sessionId });
        throw err;
      }
    },
    [leaveChat, loadStored],
  );

  /** Start an empty chat; `projectId` files it under that project on its first message. */
  const newSession = useCallback(
    (projectId: string | null = null) => {
      leaveChat();
      dispatch({ type: "NEW_SESSION", projectId });
    },
    [leaveChat],
  );

  const reconcile = useCallback(
    async (sessionId: string) => {
      try {
        const stored = await loadStored(sessionId);
        dispatch({ type: "SESSION_REFRESHED", sessionId, ...stored });
      } catch {
        /* keep what is on screen */
      }
    },
    [loadStored],
  );

  const handleStreamEvent = useCallback((event: StreamEvent) => {
    const { type, data } = event;
    switch (type) {
      case "token":
        dispatch({ type: "TOKEN_APPENDED", delta: String(data.delta ?? "") });
        break;
      case "reasoning":
        dispatch({ type: "REASONING_APPENDED", delta: String(data.delta ?? "") });
        break;
      case "tool_start":
        dispatch({
          type: "TOOL_START",
          callId: String(data.call_id),
          toolName: String(data.tool_name),
          args: data.args,
        });
        break;
      case "tool_result":
        if (data.tool_name === "panel_save" || data.tool_name === "panel_delete")
          window.dispatchEvent(new Event(PANELS_CHANGED));
        dispatch({
          type: "TOOL_RESULT",
          callId: String(data.call_id),
          isError: Boolean(data.is_error),
          result: data.result,
          error: data.error ? String(data.error) : undefined,
          elapsedMs: typeof data.elapsed_ms === "number" ? data.elapsed_ms : undefined,
        });
        break;
      case "tool_output": {
        // Live output of a running tool. Only the browser's screenshots are drawn;
        // they go straight to their own store (several a second) rather than the reducer.
        if (data.stream === "browser_frame" && typeof data.data === "string") {
          const frame = parseBrowserFrame(String(data.call_id), data.data);
          if (frame) useBrowserFrames.getState().setFrame(frame.callId, frame);
        }
        break;
      }
      case "clarification_request":
        dispatch({
          type: "CLARIFICATION_REQUESTED",
          clarificationId: String(data.clarification_id),
          question: String(data.question ?? ""),
          options: (data.options as string[]) || [],
          allowFreeText: Boolean(data.allow_free_text ?? true),
        });
        break;
      default:
        break;
    }
  }, []);

  /** Run one stream as the foreground one. */
  const begin = useCallback(
    (sessionId: string | null, start: (onEvent: (e: StreamEvent) => void) => AbortController) => {
      leaveChat();
      const stream: Stream = { sessionId, controller: null, missed: false };
      streams.current.add(stream);
      foreground.current = stream;
      stream.controller = start((event) => {
        if (event.type === "session") {
          stream.sessionId = String(event.data.session_id);
          if (foreground.current === stream)
            dispatch({ type: "SESSION_ANNOUNCED", sessionId: stream.sessionId });
          changedRef.current?.();
          return;
        }
        if (event.type === "result") {
          streams.current.delete(stream);
          const sid = event.data.session_id ? String(event.data.session_id) : stream.sessionId;
          stream.sessionId = sid;
          if (foreground.current === stream) {
            foreground.current = null;
            dispatch({
              type: "STREAM_FINISHED",
              sessionId: sid || undefined,
              status: event.data.status ? String(event.data.status) : undefined,
              error: event.data.error ? String(event.data.error) : undefined,
            });
            if (stream.missed && sid) void reconcile(sid);
          }
          changedRef.current?.();
          return;
        }
        if (foreground.current !== stream) {
          stream.missed = true;
          return;
        }
        handleStreamEvent(event);
      });
    },
    [leaveChat, handleStreamEvent, reconcile],
  );

  const sendMessage = useCallback(
    (text: string, { model, attachments }: { model?: string | null; attachments?: UploadedFile[] } = {}) => {
      const { activeSessionId, draftProjectId } = stateRef.current;
      dispatch({
        type: "USER_TURN_ADDED",
        turn: {
          id: `u-${Date.now()}`,
          role: "user",
          content: text,
          attachments: attachments?.map((a) => ({ id: a.id, file_name: a.file_name, mime_type: a.mime_type })),
          toolCalls: [],
          timestamp: Date.now() / 1000,
        },
      });
      dispatch({ type: "ASSISTANT_TURN_STARTED", turn: blankAssistantTurn() });
      begin(activeSessionId, (onEvent) =>
        streamChat(
          {
            message: text,
            ...(attachments?.length ? { attachments: attachments.map((a) => ({ id: a.id, file_name: a.file_name })) } : {}),
            session_id: activeSessionId,
            model,
            // Only a brand-new chat is filed into a project this way; an existing one is moved with PATCH.
            ...(activeSessionId ? {} : { project_id: draftProjectId }),
          },
          onEvent,
        ),
      );
    },
    [begin],
  );

  /**
   * Begin a brand-new chat with its first message in one step (optionally
   * inside a project). Used where there is no open chat to send from — the
   * projects page — and avoids the trap of calling newSession() and then
   * sendMessage(): the second would still see the previous chat's state.
   */
  const startChat = useCallback(
    (
      text: string,
      { projectId = null, model }: { projectId?: string | null; model?: string | null } = {},
    ) => {
      leaveChat();
      dispatch({ type: "NEW_SESSION", projectId });
      dispatch({
        type: "USER_TURN_ADDED",
        turn: {
          id: `u-${Date.now()}`,
          role: "user",
          content: text,
          toolCalls: [],
          timestamp: Date.now() / 1000,
        },
      });
      dispatch({ type: "ASSISTANT_TURN_STARTED", turn: blankAssistantTurn() });
      begin(null, (onEvent) =>
        streamChat(
          {
            message: text,
            session_id: null,
            model,
            ...(projectId ? { project_id: projectId } : {}),
          },
          onEvent,
        ),
      );
    },
    [begin, leaveChat],
  );

  const answerClarification = useCallback(
    (answer: string) => {
      const { pendingClarification, activeSessionId } = stateRef.current;
      if (!pendingClarification?.clarificationId || !activeSessionId) return;
      dispatch({ type: "ASSISTANT_TURN_STARTED", turn: blankAssistantTurn() });
      dispatch({ type: "CLARIFICATION_ANSWERED", answer });
      begin(activeSessionId, (onEvent) =>
        streamResume(activeSessionId, pendingClarification.clarificationId, answer, onEvent),
      );
    },
    [begin],
  );

  const regenerate = useCallback(
    (model?: string | null) => {
      const { activeSessionId } = stateRef.current;
      if (!activeSessionId) return;
      dispatch({ type: "REGENERATE_START" });
      dispatch({ type: "ASSISTANT_TURN_STARTED", turn: blankAssistantTurn() });
      begin(activeSessionId, (onEvent) => streamRegenerate(activeSessionId, { model }, onEvent));
    },
    [begin],
  );

  const stop = useCallback(() => {
    const { activeSessionId } = stateRef.current;
    if (activeSessionId) api.stop(activeSessionId).catch(() => {});
    const fg = foreground.current;
    if (fg) {
      streams.current.delete(fg); // an aborted stream never sends its "result"
      fg.controller?.abort();
      foreground.current = null;
    }
    dispatch({ type: "STOP_REQUESTED" });
  }, []);

  /** The chat on screen was renamed / moved from outside (the header, a dialog). */
  const setMeta = useCallback(
    (sessionId: string, meta: { title?: string | null; projectId?: string | null }) => {
      dispatch({ type: "SESSION_META", sessionId, ...meta });
    },
    [],
  );

  /** The chat on screen no longer exists (deleted). */
  const dropSession = useCallback(
    (sessionId: string) => {
      if (stateRef.current.activeSessionId === sessionId) leaveChat();
      dispatch({ type: "SESSION_GONE", sessionId });
    },
    [leaveChat],
  );

  return {
    ...state,
    selectSession,
    newSession,
    sendMessage,
    startChat,
    answerClarification,
    regenerate,
    stop,
    setMeta,
    dropSession,
  };
}

export type ChatApi = ReturnType<typeof useChat>;

export const ChatContext = createContext<ChatApi | null>(null);

export function useChatContext() {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error("useChatContext must be used inside ChatProvider");
  return ctx;
}
