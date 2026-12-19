import { ISENGARD_MARKER } from "./pull-request-marker.ts";

/** The fixed closing sentence of the merger's "look again" comment, which older ones carry without the marker. */
const LOOK_AGAIN_SENTENCE = "This update holds code you haven't seen.";

/** Who wrote an item, and where it lives; every item the reader returns has these. */
export interface CommentSource {
  readonly id: string;
  readonly author: string;
  readonly body: string;
  readonly url: string;
  readonly createdAt: string;
  readonly viewerDidAuthor: boolean;
}

/** A comment in a review thread, with the review it belongs to. */
export interface ThreadComment extends CommentSource {
  readonly reviewId: string | null;
  readonly reviewState: string | null;
  /** The diff lines GitHub shows above the comment; empty for a comment on a whole file. */
  readonly diffHunk: string;
}

export interface ReviewThread {
  readonly id: string;
  readonly path: string;
  readonly line: number | null;
  readonly originalLine: number | null;
  readonly isResolved: boolean;
  readonly isOutdated: boolean;
  readonly comments: readonly ThreadComment[];
}

export interface PullRequestReview extends CommentSource {
  readonly state: string;
  readonly submittedAt: string | null;
}

/** What the reader returns for a pull request. */
export interface ReviewComments {
  readonly account: string;
  readonly threads: readonly ReviewThread[];
  readonly reviews: readonly PullRequestReview[];
  readonly comments: readonly CommentSource[];
}

export type CommentKind = "thread" | "review" | "comment";
export type SkipReason = "other-author" | "isengard" | "resolved" | "handled";

/** A comment to send to the fixer. */
export interface CommentToSend {
  readonly id: string;
  readonly kind: CommentKind;
  readonly path: string | null;
  readonly line: number | null;
  readonly outdated: boolean;
  readonly author: string;
  readonly body: string;
  readonly url: string;
}

/** An open thread whose comments by the account were all handled before. */
export interface HandledThread {
  readonly id: string;
  readonly path: string;
  readonly line: number | null;
  readonly outdated: boolean;
  readonly comments: readonly {
    readonly id: string;
    readonly body: string;
    readonly url: string;
  }[];
}

export interface SkippedComment {
  readonly id: string;
  readonly kind: CommentKind;
  readonly path: string | null;
  readonly line: number | null;
  readonly author: string;
  readonly body: string;
  readonly url: string;
  readonly reason: SkipReason;
}

export interface ChosenComments {
  readonly send: readonly CommentToSend[];
  readonly handledThreads: readonly HandledThread[];
  readonly skipped: readonly SkippedComment[];
}

interface Group {
  readonly time: number;
  readonly items: readonly CommentToSend[];
}

/** The sentence counts only where Isengard puts it, on the last line: the developer may quote it and reply below. */
const isIsengards = (body: string): boolean =>
  body.includes(ISENGARD_MARKER) ||
  (body.trimEnd().split("\n").at(-1) ?? "").startsWith(LOOK_AGAIN_SENTENCE);

const timeOf = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
};

function skipReason(item: CommentSource): SkipReason | undefined {
  if (isIsengards(item.body)) return "isengard";
  return item.viewerDidAuthor ? undefined : "other-author";
}

const skipped = (
  item: CommentSource,
  kind: CommentKind,
  reason: SkipReason,
  path: string | null = null,
  line: number | null = null,
): SkippedComment => ({
  id: item.id,
  kind,
  path,
  line,
  author: item.author,
  body: item.body,
  url: item.url,
  reason,
});

function choosePlain(
  items: readonly CommentSource[],
  kind: "review" | "comment",
  handled: ReadonlySet<string>,
): { groups: Group[]; skips: SkippedComment[] } {
  const groups: Group[] = [];
  const skips: SkippedComment[] = [];
  for (const item of items) {
    if (item.body.trim() === "") continue;
    const reason = skipReason(item) ?? (handled.has(item.id) ? "handled" : undefined);
    if (reason) {
      skips.push(skipped(item, kind, reason));
      continue;
    }
    const sent: CommentToSend = {
      id: item.id,
      kind,
      path: null,
      line: null,
      outdated: false,
      author: item.author,
      body: item.body,
      url: item.url,
    };
    groups.push({ time: timeOf(item.createdAt), items: [sent] });
  }
  return { groups, skips };
}

function chooseThread(
  thread: ReviewThread,
  handled: ReadonlySet<string>,
): { group?: Group; handledThread?: HandledThread; skips: SkippedComment[] } {
  const line = thread.line ?? thread.originalLine;
  const visible = thread.comments.filter((c) => c.reviewState !== "PENDING");
  if (thread.isResolved) {
    return { skips: visible.map((c) => skipped(c, "thread", "resolved", thread.path, line)) };
  }
  const skips: SkippedComment[] = [];
  const own: ThreadComment[] = [];
  for (const c of visible) {
    const reason = skipReason(c);
    if (reason) skips.push(skipped(c, "thread", reason, thread.path, line));
    else own.push(c);
  }
  const first = own.at(0);
  if (!first) return { skips };
  if (own.every((c) => handled.has(c.id))) {
    const comments = own.map((c) => ({ id: c.id, body: c.body, url: c.url }));
    return {
      handledThread: {
        id: thread.id,
        path: thread.path,
        line,
        outdated: thread.isOutdated,
        comments,
      },
      skips,
    };
  }
  const items = own.map((c): CommentToSend => ({
    id: c.id,
    kind: "thread",
    path: thread.path,
    line,
    outdated: thread.isOutdated,
    author: c.author,
    body: c.body,
    url: c.url,
  }));
  return { group: { time: timeOf(first.createdAt), items }, skips };
}

/** Which of the developer's comments on a pull request go to the fixer, which are skipped and why. */
export function chooseComments(read: ReviewComments, handledIds: Iterable<string>): ChosenComments {
  const handled = new Set(handledIds);
  const groups: Group[] = [];
  const skips: SkippedComment[] = [];
  const handledThreads: HandledThread[] = [];
  for (const thread of read.threads) {
    const chosen = chooseThread(thread, handled);
    if (chosen.group) groups.push(chosen.group);
    if (chosen.handledThread) handledThreads.push(chosen.handledThread);
    skips.push(...chosen.skips);
  }
  const reviews = choosePlain(
    read.reviews.filter((r) => r.state !== "PENDING"),
    "review",
    handled,
  );
  const plain = choosePlain(read.comments, "comment", handled);
  groups.push(...reviews.groups, ...plain.groups);
  skips.push(...reviews.skips, ...plain.skips);
  const ordered = groups
    .map((group, index) => ({ group, index }))
    .sort((a, b) => a.group.time - b.group.time || a.index - b.index);
  return { send: ordered.flatMap((o) => o.group.items), handledThreads, skipped: skips };
}

/** A comment to send with the label the fixer's prompt and report refer to it by. */
export interface LabelledComment extends CommentToSend {
  readonly label: string;
  /** The diff excerpt of a thread comment, as GitHub showed it; empty for other comments. */
  readonly diffHunk: string;
}

/** Labels the comments `C1`, `C2`, … in the order given; a thread comment keeps its diff excerpt. */
export function labelComments(
  send: readonly CommentToSend[],
  read: ReviewComments,
): LabelledComment[] {
  const hunks = new Map(
    read.threads.flatMap((t) => t.comments.map((c) => [c.id, c.diffHunk] as const)),
  );
  return send.map((c, i) => ({
    ...c,
    label: `C${String(i + 1)}`,
    diffHunk: hunks.get(c.id) ?? "",
  }));
}
