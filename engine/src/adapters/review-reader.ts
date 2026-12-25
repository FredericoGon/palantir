import { execFileSync } from "node:child_process";
import type {
  CommentSource,
  PullRequestReview,
  ReviewComments,
  ReviewThread,
  ThreadComment,
} from "../core/fix-comments.ts";
import {
  COMMENTS_QUERY,
  REVIEWS_QUERY,
  THREAD_COMMENTS_QUERY,
  THREADS_QUERY,
} from "./review-queries.ts";

/**
 * GitHub's largest page. A size of 1 loses reviews: after a page that ends on the account's unsubmitted review, which
 * GitHub lists first, it returns an empty last page.
 */
export const DEFAULT_PAGE_SIZE = 100;

interface Page<T> {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: T[];
}

interface RawItem {
  id: string;
  body: string;
  url: string;
  createdAt: string;
  viewerDidAuthor: boolean;
  author: { login: string } | null;
}

interface RawThreadComment extends RawItem {
  diffHunk: string;
  pullRequestReview: { id: string; state: string } | null;
}

interface RawThread {
  id: string;
  path: string;
  line: number | null;
  originalLine: number | null;
  subjectType: string;
  isResolved: boolean;
  isOutdated: boolean;
  comments: Page<RawThreadComment>;
}

type Variables = Record<string, string | number | null>;

/** Runs one query through `gh api graphql`; `gh` fills `{owner}` and `{repo}` in from the repository. */
export function graphql(cwd: string, query: string, variables: Variables): unknown {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [key, value] of Object.entries(variables)) {
    if (value === null) continue;
    // Only `-F` fills the `{owner}` and `{repo}` placeholders; the other strings stay raw so a cursor is never converted.
    const typed = typeof value === "number" || value.startsWith("{");
    args.push(typed ? "-F" : "-f", `${key}=${String(value)}`);
  }
  const out = execFileSync("gh", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
  const parsed = JSON.parse(out) as { data?: unknown };
  return parsed.data;
}

const repositoryVariables = (number: number): Variables => ({
  owner: "{owner}",
  name: "{repo}",
  number,
});

/** Reads every page of a list: `pageOf` runs the query for one cursor. */
function readAllPages<T>(pageOf: (after: string | null) => Page<T>): T[] {
  const items: T[] = [];
  let after: string | null = null;
  for (;;) {
    const page = pageOf(after);
    items.push(...page.nodes);
    if (!page.pageInfo.hasNextPage || page.pageInfo.endCursor === null) return items;
    after = page.pageInfo.endCursor;
  }
}

const sourceOf = (raw: RawItem): CommentSource => ({
  id: raw.id,
  author: raw.author?.login ?? "ghost",
  body: raw.body,
  url: raw.url,
  createdAt: raw.createdAt,
  viewerDidAuthor: raw.viewerDidAuthor,
});

const threadCommentOf = (raw: RawThreadComment): ThreadComment => ({
  ...sourceOf(raw),
  reviewId: raw.pullRequestReview?.id ?? null,
  reviewState: raw.pullRequestReview?.state ?? null,
  diffHunk: raw.diffHunk,
});

function listOf<T>(
  cwd: string,
  query: string,
  variables: Variables,
  pick: (data: never) => Page<T>,
): T[] {
  return readAllPages((after) => pick(graphql(cwd, query, { ...variables, after }) as never));
}

/** A thread's comments to their last page: the first page came with the thread. */
function commentsOfThread(cwd: string, raw: RawThread, size: number): RawThreadComment[] {
  const first = raw.comments;
  if (!first.pageInfo.hasNextPage || first.pageInfo.endCursor === null) return first.nodes;
  const rest = readAllPages((after) => {
    const data = graphql(cwd, THREAD_COMMENTS_QUERY, {
      thread: raw.id,
      first: size,
      after: after ?? first.pageInfo.endCursor,
    }) as {
      node: { comments: Page<RawThreadComment> };
    };
    return data.node.comments;
  });
  return [...first.nodes, ...rest];
}

/** A comment on a whole file comes with line 1 from GitHub, which would point the fixer at the wrong place. */
function threadOf(cwd: string, raw: RawThread, size: number): ReviewThread {
  const wholeFile = raw.subjectType === "FILE";
  return {
    id: raw.id,
    path: raw.path,
    line: wholeFile ? null : raw.line,
    originalLine: wholeFile ? null : raw.originalLine,
    isResolved: raw.isResolved,
    isOutdated: raw.isOutdated,
    comments: commentsOfThread(cwd, raw, size).map(threadCommentOf),
  };
}

/** Reads a pull request's review threads, reviews and plain comments, each list to its last page. */
export function readReviewComments(
  cwd: string,
  number: number,
  pageSize: number = DEFAULT_PAGE_SIZE,
): ReviewComments {
  const base = repositoryVariables(number);
  let account = "";
  const threads = readAllPages<RawThread>((after) => {
    const data = graphql(cwd, THREADS_QUERY, {
      ...base,
      first: pageSize,
      commentsFirst: pageSize,
      after,
    }) as {
      viewer: { login: string };
      repository: { pullRequest: { reviewThreads: Page<RawThread> } };
    };
    account = data.viewer.login;
    return data.repository.pullRequest.reviewThreads;
  }).map((raw) => threadOf(cwd, raw, pageSize));
  const reviews = listOf<RawItem & { state: string; submittedAt: string | null }>(
    cwd,
    REVIEWS_QUERY,
    { ...base, first: pageSize },
    (data: {
      repository: {
        pullRequest: { reviews: Page<RawItem & { state: string; submittedAt: string | null }> };
      };
    }) => data.repository.pullRequest.reviews,
  ).map((raw): PullRequestReview => ({
    ...sourceOf(raw),
    state: raw.state,
    submittedAt: raw.submittedAt,
  }));
  const comments = listOf<RawItem>(
    cwd,
    COMMENTS_QUERY,
    { ...base, first: pageSize },
    (data: { repository: { pullRequest: { comments: Page<RawItem> } } }) =>
      data.repository.pullRequest.comments,
  ).map(sourceOf);
  return { account, threads, reviews, comments };
}
