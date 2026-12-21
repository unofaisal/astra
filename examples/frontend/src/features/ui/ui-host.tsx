import { useCallback, useMemo, type ReactNode } from "react";
import { api, apiErrorText } from "@/lib/api";
import { asUiMessage } from "@/features/ui/ui-messages";
import { useChatContext } from "@/features/chat/use-chat";
import { ActionProvider, type ActionRunner } from "@/features/ui/actions";
import { FormHostProvider } from "@/features/ui/blocks";
import { splitSecrets, stepsOf, visibleFields } from "@/features/ui/form-logic";
import type { FormSubmit } from "@/features/ui/form";
import type { FormSpec } from "@/features/ui/spec";

/**
 * Connects cards, panels and forms to the chat. Choosing an action says its
 * `message` to the agent as the person; submitting a form says the answers
 * the same way. Anything typed into a `secret` field goes to the server's
 * secret store instead, and the agent is told only that it exists and its name.
 */
export function ChatUiHost({ children }: { children: ReactNode }) {
  const { sendMessage, turns } = useChatContext();
  const working = Boolean(turns.at(-1)?.streaming);

  const run: ActionRunner = useCallback(
    (a) => {
      if (a.href) window.open(a.href, "_blank", "noopener,noreferrer");
      if (!a.message) return { ok: true };
      if (working)
        return { ok: false, message: "The agent is still working. Try again in a moment." };
      sendMessage(a.silent ? asUiMessage(a.message) : a.message);
      return { ok: true };
    },
    [sendMessage, working],
  );

  const forms = useMemo(
    () =>
      (spec: FormSpec): FormSubmit =>
      async (values, files) => {
        if (working)
          return { ok: false, message: "The agent is still working. Try again in a moment." };
        const { plain, secrets } = splitSecrets(spec, values);
        try {
          for (const [name, value] of Object.entries(secrets)) await api.putSecret(name, value);
        } catch (e) {
          return { ok: false, message: `Couldn't store your password safely: ${apiErrorText(e)}` };
        }
        const fileNames = Object.entries(files).flatMap(([k, v]) =>
          v.length ? [`${k}: ${v.map((f) => f.name).join(", ")}`] : [],
        );
        const lines = [
          `Submitted “${spec.title ?? spec.id}” (form ${spec.id}):`,
          JSON.stringify(plain),
        ];
        const names = Object.keys(secrets);
        if (names.length)
          lines.push(
            `Stored securely, not shown to you; use them by name with browser_type's secret argument: ${names.join(", ")}.`,
          );
        if (fileNames.length) lines.push(`Files chosen (not uploaded): ${fileNames.join("; ")}.`);
        sendMessage(asUiMessage(lines.join("\n")));
        return { ok: true };
      },
    [sendMessage, working],
  );

  return (
    <ActionProvider run={run}>
      <FormHostProvider value={forms}>{children}</FormHostProvider>
    </ActionProvider>
  );
}

/** Which fields a spec would show for these values; exported for tests. */
export const fieldNames = (spec: FormSpec, values: Record<string, unknown>) =>
  stepsOf(spec).flatMap((s) => visibleFields(s.fields, values as never).map((f) => f.name));
