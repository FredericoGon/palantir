/** One read-only bind mount for the shared glossary file. */
export interface GlossaryMount {
  readonly hostPath: string;
  readonly sandboxPath: string;
  readonly readonly: true;
}

/** Fixed path inside a Docker or Podman sandbox where the shared glossary file is mounted read-only. */
export const CONTAINER_GLOSSARY_PATH = "/home/agent/shared-glossary.md";

export type GlossarySandbox = "bwrap" | "docker" | "podman" | "seatbelt" | "no-sandbox";

export type GlossaryProblemKind = "missing" | "directory" | "not-a-file" | "unreadable";

/** Where the shared glossary appears to an agent inside `sandbox`, or `undefined` when absent. */
export function glossarySandboxPath(
  sandbox: GlossarySandbox,
  hostPath: string | undefined,
): string | undefined {
  if (hostPath === undefined) return undefined;
  return sandbox === "docker" || sandbox === "podman" ? CONTAINER_GLOSSARY_PATH : hostPath;
}

/** The read-only mount list for a resolved file path (at `sandboxPath`, defaulting to `hostPath`), or empty when absent. */
export function glossaryMount(
  hostPath: string | undefined,
  sandboxPath: string | undefined = hostPath,
): readonly GlossaryMount[] {
  return hostPath === undefined || sandboxPath === undefined
    ? []
    : [{ hostPath, sandboxPath, readonly: true }];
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

/** Added to every retro prompt when the project uses a shared glossary. */
export const GLOSSARY_RETRO_EXTRA =
  'This project uses a shared glossary. If you noticed a term that is missing, unclear, or at odds with `CONTEXT.md` or the ticket, report it in `findings` with `"kind": "glossary-suggestion"`. The `summary` names the term; the `detail` gives the proposed wording and why. Do not write it into the project and do not use `glossary-suggestion` as a failed command verdict: Isengard sends glossary suggestions to the lesson inbox.';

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

/** Appends the shared glossary Context lines to `prompt`, or returns `prompt` unchanged when absent. */
export function withGlossaryContext(prompt: string, sandboxPath: string | undefined): string {
  return sandboxPath === undefined ? prompt : `${prompt}\n\n${glossaryContext(sandboxPath)}`;
}

/** One `key=value` field of `--mount`, which Docker reads as CSV: quotes go around the whole field, not the value. */
function mountField(field: string): string {
  return /[,"\n]/u.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
}

/**
 * The `docker` arguments for the short-lived container check that the resolved glossary reaches a container as a
 * regular file through `--mount type=bind` (which fails when Docker cannot see the file, unlike `-v`).
 */
export function dockerGlossaryCheckArgs(image: string, hostPath: string): readonly string[] {
  return [
    "run",
    "--rm",
    "--entrypoint",
    "sh",
    "--mount",
    `type=bind,${mountField(`source=${hostPath}`)},target=${CONTAINER_GLOSSARY_PATH},readonly`,
    image,
    "-c",
    `test -f ${CONTAINER_GLOSSARY_PATH}`,
  ];
}

/**
 * The user-facing error when a Docker container cannot see the shared glossary as a regular file.
 * Names the full host path and the two fixes: share its folder with Docker, or move the file into a shared folder.
 */
export function dockerGlossaryProblemMessage(fullPath: string): string {
  return `Docker containers cannot see the shared glossary (${fullPath}) as a regular file. Share its folder with Docker, or move the file into a shared folder.`;
}
