export type Piece = { text: string; match: boolean };

/**
 * Split `text` into pieces, flagging the parts that match the words of
 * `query` (case-insensitive, any order). Lossless: joining the pieces gives
 * back `text`, so it is safe to render in place of the original.
 */
export function highlightPieces(text: string, query: string): Piece[] {
  const words = [
    ...new Set(
      query
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 0),
    ),
  ];
  if (words.length === 0 || !text) return [{ text, match: false }];
  const escaped = words
    .sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${escaped.join("|")})`, "gi");
  const pieces: Piece[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    if (m[0].length === 0) continue;
    if (at > last) pieces.push({ text: text.slice(last, at), match: false });
    pieces.push({ text: m[0], match: true });
    last = at + m[0].length;
  }
  if (last < text.length) pieces.push({ text: text.slice(last), match: false });
  return pieces.length > 0 ? pieces : [{ text, match: false }];
}
