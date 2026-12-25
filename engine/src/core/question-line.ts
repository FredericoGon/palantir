/** A first line that is only the "What" label, as a bullet, a heading or plain text. */
const LONE_LABEL = /^(?:[-*+]\s+|#+\s+)?(?:\*\*|__)?What:?(?:\*\*|__)?:?$/i;

/** The one line that stands for a Question in a run summary: its first, or the next when the first is only the "What" label. */
export function questionLine(text: string): string {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const first = lines.at(0) ?? "";
  return LONE_LABEL.test(first) ? (lines.at(1) ?? first) : first;
}
