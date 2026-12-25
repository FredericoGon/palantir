import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { codexAuthFile } from "../home.ts";

/** Whether an executable named `program` exists on `pathVariable`. */
export function findExecutableOnPath(
  program: string,
  pathVariable: string | undefined = process.env.PATH,
): string | undefined {
  for (const dir of (pathVariable ?? "").split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, program);
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return realpathSync(file);
    } catch {
      // Not executable or absent in this PATH entry.
    }
  }
  return undefined;
}

/** Finds Codex and checks Isengard's sign-in without starting Codex or reading its files. */
export function codexProgram(pathVariable?: string): { program: string } | { refusal: string } {
  const program = findExecutableOnPath("codex", pathVariable);
  if (program === undefined) {
    return {
      refusal:
        "Codex needs `codex`, which was not found on your PATH. Install the Codex CLI, then run `isengard login codex`.",
    };
  }
  if (!existsSync(codexAuthFile())) {
    return {
      refusal: `Codex has no sign-in for Isengard (${codexAuthFile()} is missing). Run \`isengard login codex\`.`,
    };
  }
  return { program };
}
