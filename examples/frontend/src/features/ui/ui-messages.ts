/**
 * Answers given through a card (a submitted form, a button marked `silent`) are
 * sent to the agent as an ordinary user message with this prefix. The agent
 * reads it as the person's reply; the chat does not draw it as a user bubble,
 * because the card itself already shows what happened (and the assistant's
 * turns before and after it read as one continuous reply).
 */
export const UI_MARKER = "[ui] ";

/** The harness shows the model a tool's screenshot as a user message with this prefix (see astra/attachments.py). Never drawn. */
export const TOOL_OUTPUT_MARKER = "[tool-output] ";
export const isToolOutputMessage = (text: string | undefined) => typeof text === "string" && text.startsWith(TOOL_OUTPUT_MARKER);

export const asUiMessage = (text: string) => `${UI_MARKER}${text}`;
export const isUiMessage = (text: string | undefined) =>
  typeof text === "string" && text.startsWith(UI_MARKER);
