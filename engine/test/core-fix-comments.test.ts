import { describe, expect, it } from "vitest";
import {
  chooseComments,
  type CommentSource,
  type ReviewComments,
  type ReviewThread,
  type ThreadComment,
} from "../src/core/fix-comments.ts";
import { ISENGARD_MARKER } from "../src/core/pull-request-marker.ts";

const item = (id: string, over: Partial<CommentSource> = {}): CommentSource => ({
  id,
  author: "me",
  body: `body of ${id}`,
  url: `https://example.test/${id}`,
  createdAt: "2026-01-01T10:00:00Z",
  viewerDidAuthor: true,
  ...over,
});

const inThread = (id: string, over: Partial<ThreadComment> = {}): ThreadComment => ({
  ...item(id),
  reviewId: "R1",
  reviewState: "COMMENTED",
  diffHunk: "@@ -1 +1 @@",
  ...over,
});

const thread = (
  id: string,
  comments: ThreadComment[],
  over: Partial<ReviewThread> = {},
): ReviewThread => ({
  id,
  path: "src/a.ts",
  line: 10,
  originalLine: 8,
  isResolved: false,
  isOutdated: false,
  comments,
  ...over,
});

const read = (over: Partial<ReviewComments> = {}): ReviewComments => ({
  account: "me",
  threads: [],
  reviews: [],
  comments: [],
  ...over,
});

const review = (id: string, over: Record<string, unknown> = {}) => ({
  ...item(id),
  state: "COMMENTED",
  submittedAt: "2026-01-01T10:00:00Z",
  ...over,
});

const ids = (r: ReturnType<typeof chooseComments>) => r.send.map((s) => s.id);
const reasons = (r: ReturnType<typeof chooseComments>) =>
  r.skipped.map((s) => `${s.id}:${s.reason}`);

describe("chooseComments: whose", () => {
  it("sends the account's comments and skips others by viewerDidAuthor, never by name", () => {
    const result = chooseComments(
      read({
        comments: [
          item("c1"),
          item("c2", { viewerDidAuthor: false }),
          item("c3", { author: "other", viewerDidAuthor: true }),
        ],
      }),
      [],
    );
    expect(ids(result)).toEqual(["c1", "c3"]);
    expect(reasons(result)).toEqual(["c2:other-author"]);
  });

  it("skips comments with the marker and old look-again comments without it", () => {
    const old =
      "Merged.\n\nThis update holds code you haven't seen. Look again, then merge once more with `isengard merge x`.";
    const result = chooseComments(
      read({
        comments: [
          item("c1", { body: `hi\n\n${ISENGARD_MARKER}` }),
          item("c2", { body: old }),
          item("c3"),
        ],
      }),
      [],
    );
    expect(ids(result)).toEqual(["c3"]);
    expect(reasons(result)).toEqual(["c1:isengard", "c2:isengard"]);
  });

  it("sends a comment that quotes the look-again sentence and replies below it", () => {
    const body = "> This update holds code you haven't seen. Look again.\n\nThe rename is wrong.";
    expect(ids(chooseComments(read({ comments: [item("c1", { body })] }), []))).toEqual(["c1"]);
    const pasted = `This update holds code you haven't seen.\n\nWhich part?`;
    const result = chooseComments(read({ comments: [item("c2", { body: pasted })] }), []);
    expect(ids(result)).toEqual(["c2"]);
  });
});

describe("chooseComments: threads", () => {
  it("sends unresolved threads, outdated or not, with the path and line", () => {
    const result = chooseComments(
      read({
        threads: [
          thread("T1", [inThread("a")]),
          thread("T2", [inThread("b")], { isOutdated: true, line: null }),
        ],
      }),
      [],
    );
    expect(result.send).toMatchObject([
      { id: "a", kind: "thread", path: "src/a.ts", line: 10, outdated: false },
      { id: "b", kind: "thread", path: "src/a.ts", line: 8, outdated: true },
    ]);
  });

  it("skips resolved threads as resolved, with their place", () => {
    const result = chooseComments(
      read({ threads: [thread("T1", [inThread("a")], { isResolved: true })] }),
      [],
    );
    expect(result.send).toEqual([]);
    expect(result.skipped).toMatchObject([
      { id: "a", reason: "resolved", path: "src/a.ts", line: 10 },
    ]);
  });

  it("sends the account's comments in a thread in order and lists the others as skipped", () => {
    const result = chooseComments(
      read({
        threads: [
          thread("T1", [
            inThread("a"),
            inThread("b", { viewerDidAuthor: false }),
            inThread("c", { body: ISENGARD_MARKER }),
            inThread("d"),
          ]),
        ],
      }),
      [],
    );
    expect(ids(result)).toEqual(["a", "d"]);
    expect(reasons(result)).toEqual(["b:other-author", "c:isengard"]);
  });

  it("puts an open thread whose comments are all handled under already handled", () => {
    const result = chooseComments(
      read({ threads: [thread("T1", [inThread("a"), inThread("b", { viewerDidAuthor: false })])] }),
      ["a"],
    );
    expect(result.send).toEqual([]);
    expect(result.handledThreads).toMatchObject([
      { id: "T1", path: "src/a.ts", comments: [{ id: "a" }] },
    ]);
  });

  it("sends the whole of the account's side again after a new reply", () => {
    const result = chooseComments(
      read({ threads: [thread("T1", [inThread("a"), inThread("b")])] }),
      ["a"],
    );
    expect(ids(result)).toEqual(["a", "b"]);
    expect(result.handledThreads).toEqual([]);
  });

  it("ignores comments of a pending review", () => {
    const result = chooseComments(
      read({ threads: [thread("T1", [inThread("a", { reviewState: "PENDING" })])] }),
      [],
    );
    expect(result).toEqual({ send: [], handledThreads: [], skipped: [] });
  });
});

describe("chooseComments: reviews and plain comments", () => {
  it("sends them once, never when empty, and skips handled ones", () => {
    const result = chooseComments(
      read({
        reviews: [
          review("r1"),
          review("r2", { body: "  \n" }),
          review("r3"),
          review("r4", { state: "PENDING" }),
        ],
        comments: [item("c1"), item("c2", { body: "" })],
      }),
      ["r3", "c1"],
    );
    expect(ids(result)).toEqual(["r1"]);
    expect(reasons(result)).toEqual(["r3:handled", "c1:handled"]);
  });

  it("keeps an edited handled comment handled", () => {
    const result = chooseComments(read({ comments: [item("c1", { body: "edited" })] }), ["c1"]);
    expect(result.send).toEqual([]);
  });
});

describe("chooseComments: order", () => {
  it("orders by time, a thread by its first comment to send, its comments together", () => {
    const result = chooseComments(
      read({
        threads: [
          thread("T1", [
            inThread("t1", { createdAt: "2026-01-01T12:00:00Z" }),
            inThread("t2", { createdAt: "2026-01-01T09:00:00Z" }),
          ]),
        ],
        reviews: [review("r1", { createdAt: "2026-01-01T11:00:00Z" })],
        comments: [item("c1", { createdAt: "2026-01-01T08:00:00Z" })],
      }),
      [],
    );
    expect(ids(result)).toEqual(["c1", "r1", "t1", "t2"]);
  });

  it("places a thread with a new reply by its first comment, which is sent again", () => {
    const result = chooseComments(
      read({
        threads: [
          thread("T1", [
            inThread("t1", { createdAt: "2026-01-01T08:00:00Z" }),
            inThread("t2", { createdAt: "2026-01-01T12:00:00Z" }),
          ]),
        ],
        comments: [item("c1")],
      }),
      ["t1"],
    );
    expect(ids(result)).toEqual(["t1", "t2", "c1"]);
  });
});
