import type { Turn } from "@/lib/types";

/** A chat as readable Markdown: who said what, and which tools ran. */
export function turnsToMarkdown(turns: Turn[], title: string | null): string {
  const lines = [`# ${title || "Chat"}`, ""];
  for (const t of turns) {
    lines.push(`### ${t.role === "user" ? "You" : "Assistant"}`, "");
    for (const c of t.toolCalls ?? []) {
      lines.push(`> Tool \`${c.toolName}\` — ${c.status}`);
    }
    if ((t.toolCalls ?? []).length > 0) lines.push("");
    lines.push(t.content || "_(no text)_", "");
  }
  return lines.join("\n");
}

/** A filesystem-safe file name from a chat title. */
export function exportFileName(title: string | null, ext = "md"): string {
  const base = (title || "chat").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${base || "chat"}.${ext}`;
}

/** Save text as a file through the browser (no server round-trip). */
export function downloadText(fileName: string, text: string, mime = "text/markdown"): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
