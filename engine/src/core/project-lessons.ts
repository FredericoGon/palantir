import type { FindingKind } from "../records.ts";
import { GLOSSARY_RETRO_EXTRA } from "./glossary.ts";

/** Where a retro's project lessons go: committed to the branch (`commit`) or only to the lesson inbox (`inbox`). */
export const PROJECT_LESSONS = ["commit", "inbox"] as const;
export type ProjectLessons = (typeof PROJECT_LESSONS)[number];

/** Ends every retro prompt when the project keeps retros out of its files. */
export const INBOX_RETRO_EXTRA =
  'This project keeps retros out of its files ("projectLessons": "inbox"). Do not edit or commit any project file in this retro, its guidance files included. Only report project lessons as findings: Isengard sends them to the lesson inbox.';

/**
 * The retro prompt's extra: the role's own extra first, then the shared glossary instruction when
 * configured, then the inbox instruction when the project keeps retros out of its files.
 */
export function retroExtra(
  mode: ProjectLessons,
  ownExtra?: string,
  hasGlossary = false,
): string | undefined {
  const parts = [
    ownExtra,
    hasGlossary ? GLOSSARY_RETRO_EXTRA : undefined,
    mode === "inbox" ? INBOX_RETRO_EXTRA : undefined,
  ].filter((part): part is string => part !== undefined && part !== "");
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

/**
 * Whether a reported project lesson is kept back from the inbox, because the retro committed and the
 * lesson is reviewed in the pull request. With `inbox`, nothing is kept back.
 */
export function keepsBackLesson(
  mode: ProjectLessons,
  kind: FindingKind,
  committed: boolean,
): boolean {
  return mode === "commit" && kind === "project-lesson" && committed;
}

/** The warning for a retro that committed although the project keeps retros out of its files; undefined otherwise. */
export function retroCommitWarning(
  mode: ProjectLessons,
  branch: string,
  commits: readonly string[],
): string | undefined {
  if (mode !== "inbox" || commits.length === 0) return undefined;
  const shas = commits.map((sha) => sha.slice(0, 12)).join(", ");
  const noun = commits.length === 1 ? "a retro commit" : "retro commits";
  return `Branch ${branch} holds ${noun} (${shas}) although "projectLessons" is "inbox": the retro was told not to commit. Its lessons went to the lesson inbox; review or drop the commit before merging.`;
}

/** Prints `retroCommitWarning` when there is one. */
export function warnOnRetroCommit(
  mode: ProjectLessons,
  branch: string,
  commits: readonly string[],
  warn: (message: string) => void,
): void {
  const warning = retroCommitWarning(mode, branch, commits);
  if (warning !== undefined) warn(warning);
}
