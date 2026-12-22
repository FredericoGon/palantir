/** A commit as the ticket-key check sees it. */
export interface CommitSubject {
  sha: string;
  /** The first line of the commit message. */
  subject: string;
  /** Whether the commit has more than one parent. */
  merge: boolean;
}

/** The prefix every commit message on a keyed ticket's branch starts with. */
export const commitPrefix = (key: string): string => `${key}: `;

/** Whether a commit message starts with the ticket key's prefix. */
export const startsWithKey = (message: string, key: string): boolean =>
  message.startsWith(commitPrefix(key));

/** The Context line that tells a role to start its commit messages with the key. */
export const commitKeyLine = (key: string): string =>
  `Start every commit message on this branch with \`${commitPrefix(key)}\`, retro commits included.`;

/** The one warning naming the commits that miss the key's prefix, merge commits left out; undefined when none does. */
export function unkeyedCommitWarning(
  key: string,
  branch: string,
  commits: readonly CommitSubject[],
): string | undefined {
  const missing = commits.filter((c) => !c.merge && !startsWithKey(c.subject, key));
  if (missing.length === 0) return undefined;
  const noun = missing.length === 1 ? "commit does" : "commits do";
  const list = missing.map((c) => `- ${c.sha.slice(0, 12)} ${c.subject}`).join("\n");
  return `On branch ${branch}, ${String(missing.length)} new ${noun} not start with "${commitPrefix(key)}". Reword them before merging:\n${list}`;
}
