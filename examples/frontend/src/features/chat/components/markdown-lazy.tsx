import { Suspense, lazy } from "react";

// The Markdown renderer (parser + GitHub-flavoured tables, etc.) is the
// largest dependency of the chat. Loading it on demand keeps the first
// paint fast; until it arrives the plain text is shown, so a reply is never
// blank — it just gains its formatting a moment later.
const Rich = lazy(() => import("./markdown").then((m) => ({ default: m.Markdown })));

export function Markdown({ content }: { content: string }) {
  return (
    <Suspense fallback={<p className="whitespace-pre-wrap">{content}</p>}>
      <Rich content={content} />
    </Suspense>
  );
}
