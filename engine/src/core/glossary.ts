/** One read-only bind mount for the shared glossary file. */
export interface GlossaryMount {
  readonly hostPath: string;
  readonly sandboxPath: string;
  readonly readonly: true;
}

export type GlossaryProblemKind = "missing" | "directory" | "not-a-file" | "unreadable";

/** The read-only mount list for a resolved shared glossary path, or empty when absent. */
export function glossaryMount(fullPath: string | undefined): readonly GlossaryMount[] {
  return fullPath === undefined
    ? []
    : [{ hostPath: fullPath, sandboxPath: fullPath, readonly: true }];
}

/**
 * The user-facing error when a configured shared glossary cannot be read.
 * Names the path as written in the config, the full path it led to, and the two fixes.
 */
export function glossaryProblemMessage(
  configured: string,
  fullPath: string,
  kind: GlossaryProblemKind,
  detail?: string,
): string {
  const why = problemReason(kind, detail);
  return `The shared glossary "${configured}" (${fullPath}) ${why}. Get the file there, or set "glossary" in .isengard/config.local.json.`;
}

function problemReason(kind: GlossaryProblemKind, detail?: string): string {
  switch (kind) {
    case "missing":
      return "does not exist";
    case "directory":
      return "is a folder, not a regular file";
    case "not-a-file":
      return "is not a regular file";
    case "unreadable":
      return detail !== undefined && detail !== ""
        ? `cannot be read (${detail})`
        : "cannot be read";
  }
}

/** The Context lines that tell a role where the shared glossary is and how to use it. */
export function glossaryContext(fullPath: string): string {
  return [
    `This project uses a shared glossary at \`${fullPath}\`: use its vocabulary.`,
    "If it is long, search it for the terms your work needs rather than reading all of it.",
    "Where it disagrees with the project's own `CONTEXT.md`, `CONTEXT.md` wins.",
    "Never edit the shared glossary, and never write its path in any file, commit message or pull request.",
    "Ask a Question only when it contradicts the ticket and a wrong guess would be costly.",
  ].join("\n");
}
