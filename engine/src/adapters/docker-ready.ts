import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultImageName } from "@ai-hero/sandcastle/sandboxes/docker";
import type { SandboxName } from "../config.ts";
import {
  DOCKER_TIMEOUT_SECONDS,
  engineNotAnsweringMessage,
  hasClaudeToken,
  missingImageMessage,
  missingTokenMessage,
  otherImageUid,
  otherUserMessage,
} from "../core/docker-ready.ts";
import type { ProviderName } from "../roles.ts";

/** What a Docker command did: `ok` when it exited 0, `timedOut` when it took longer than its timeout. */
export interface DockerResult {
  ok: boolean;
  timedOut: boolean;
  stdout: string;
}

/** Runs `docker` with these arguments; replaced in tests, so that none needs a real Docker engine. */
export type DockerRunner = (args: readonly string[]) => Promise<DockerResult>;

/** Runs the real `docker`, ending it after the timeout. A `docker` that cannot be found fails like any other. */
export const runDocker: DockerRunner = (args) =>
  new Promise((resolve) => {
    execFile("docker", [...args], { timeout: DOCKER_TIMEOUT_SECONDS * 1000 }, (error, stdout) => {
      const timedOut = error?.killed === true;
      resolve({ ok: error === null, timedOut, stdout });
    });
  });

/** Why Docker is not ready to start an agent: a watch tells it apart from a failed check and tries again later. */
export class DockerNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DockerNotReadyError";
  }
}

export interface DockerCheck {
  /** The project's root directory: the image is named after it, and `.sandcastle/.env` is read in it. */
  cwd: string;
  /** The providers about to run; the token is checked when one is `claude-code`. */
  providers: readonly ProviderName[];
  run?: DockerRunner | undefined;
  /** The environment a name left empty in `.sandcastle/.env` takes its value from; `process.env` when absent. */
  env?: Readonly<Record<string, string | undefined>>;
  /** The user the image must be built for; the current one when absent, as for Sandcastle. */
  uid?: number;
}

function readEnvFile(cwd: string): string | undefined {
  try {
    return readFileSync(join(cwd, ".sandcastle", ".env"), "utf8");
  } catch {
    return undefined;
  }
}

/**
 * The first reason Docker is not ready to start an agent, with how to fix it, or undefined when it is. It looks only
 * at what is there: the engine, the image, the image's user and a declared token; it never tries the token.
 */
export async function dockerProblem(check: DockerCheck): Promise<string | undefined> {
  const run = check.run ?? runDocker;
  if (!(await run(["info"])).ok) return engineNotAnsweringMessage();
  const image = defaultImageName(check.cwd);
  const inspected = await run(["image", "inspect", image, "--format", "{{.Config.User}}"]);
  if (inspected.timedOut) return engineNotAnsweringMessage();
  if (!inspected.ok) return missingImageMessage(image);
  const uid = check.uid ?? process.getuid?.() ?? 1000;
  const imageUid = otherImageUid(inspected.stdout, uid);
  if (imageUid !== undefined) return otherUserMessage(image, imageUid, uid);
  if (
    check.providers.includes("claude-code") &&
    !hasClaudeToken(readEnvFile(check.cwd), check.env ?? process.env)
  ) {
    return missingTokenMessage();
  }
  return undefined;
}

/**
 * Throws why Docker is not ready, before any branch is cut, agent started or record written. Only the `docker`
 * sandbox is checked, and only when a provider is about to run: otherwise no Docker command runs.
 */
export async function checkDocker(
  options: { cwd: string; dockerRunner?: DockerRunner | undefined },
  config: { sandbox: SandboxName },
  providers: readonly ProviderName[],
): Promise<void> {
  if (config.sandbox !== "docker" || providers.length === 0) return;
  const why = await dockerProblem({ cwd: options.cwd, providers, run: options.dockerRunner });
  if (why !== undefined) throw new DockerNotReadyError(why);
}

/**
 * Throws why Docker is not ready to run commands with no agent, such as a merge's check: the engine and the image are
 * checked, and no sign-in is. Only the `docker` sandbox is checked.
 */
export async function checkDockerWithoutAgent(
  options: { cwd: string; dockerRunner?: DockerRunner | undefined },
  config: { sandbox: SandboxName },
): Promise<void> {
  if (config.sandbox !== "docker") return;
  const why = await dockerProblem({ cwd: options.cwd, providers: [], run: options.dockerRunner });
  if (why !== undefined) throw new DockerNotReadyError(why);
}
