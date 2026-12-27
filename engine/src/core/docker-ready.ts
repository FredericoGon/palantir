/** The seconds each Docker command may take before the engine counts as not answering. */
export const DOCKER_TIMEOUT_SECONDS = 10;

/** The two variables Claude Code signs in with, either of which is enough. */
export const CLAUDE_TOKEN_NAMES = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"] as const;

/** Claude Code's other ways to sign in: a gateway's token, or a cloud provider that has credentials of its own. */
const OTHER_CLAUDE_SIGN_INS = [
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
] as const;

/** The build command of `docs/agents/docker-sandbox.md`, with the image's real name. */
export function buildCommand(image: string): string {
  return `docker build --build-arg AGENT_UID=$(id -u) --build-arg AGENT_GID=$(id -g) -t ${image} .sandcastle`;
}

export function engineNotAnsweringMessage(): string {
  return `Docker is not answering (\`docker info\` failed or took longer than ${String(DOCKER_TIMEOUT_SECONDS)} seconds). Start Docker, then run Isengard again.`;
}

export function missingImageMessage(image: string): string {
  return `The Docker image ${image} does not exist. Build it from the project's root directory, then run Isengard again:\n  ${buildCommand(image)}`;
}

export function otherUserMessage(image: string, imageUid: number, uid: number): string {
  return `The Docker image ${image} was built for user ID ${String(imageUid)}, not yours (${String(uid)}). Rebuild it from the project's root directory, then run Isengard again:\n  ${buildCommand(image)}`;
}

/** Names the file and the two variables, never a value; `sandbox` is the one the token is missing for. */
export function missingTokenMessage(sandbox: string): string {
  const [oauth, apiKey] = CLAUDE_TOKEN_NAMES;
  return `No Claude Code token is set for the ${sandbox} sandbox. Put ${oauth} (from \`claude setup-token\`) or ${apiKey} in the project's .sandcastle/.env, with its value there or, left empty there, in the environment. Then run Isengard again.`;
}

/**
 * The image's user ID when it differs from `uid`, by Sandcastle's own rule: the numeric part before any `:` of the
 * image's `Config.User`. An empty or non-numeric user passes, as Sandcastle lets it.
 */
export function otherImageUid(configUser: string, uid: number): number | undefined {
  const imageUid = Number.parseInt(configUser.trim().split(":")[0] ?? "", 10);
  return Number.isNaN(imageUid) || imageUid === uid ? undefined : imageUid;
}

function unquote(value: string): string {
  const quoted = (mark: string): boolean =>
    value.length >= 2 && value.startsWith(mark) && value.endsWith(mark);
  if (quoted("'")) return value.slice(1, -1);
  if (!quoted('"')) return value;
  const escapes = new Map([
    ["n", "\n"],
    ["r", "\r"],
    ["t", "\t"],
    ["\\", "\\"],
  ]);
  return value.slice(1, -1).replaceAll(/\\([nrt\\])/gu, (_, ch: string) => escapes.get(ch) ?? ch);
}

/** The names and values in a `.sandcastle/.env`, read as Sandcastle reads it; a later line wins. */
export function parseEnvFile(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    const eq = trimmed.indexOf("=");
    if (trimmed === "" || trimmed.startsWith("#") || eq === -1) continue;
    entries.set(trimmed.slice(0, eq).trim(), unquote(trimmed.slice(eq + 1).trim()));
  }
  return entries;
}

/**
 * Whether Sandcastle would pass one of these variables into the sandbox: it is in `.sandcastle/.env` (`fileText`,
 * undefined when there is no file) with a value there or, when empty there, in `env`.
 */
function passesAny(
  names: readonly string[],
  fileText: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (fileText === undefined) return false;
  const declared = parseEnvFile(fileText);
  const environment = new Map(Object.entries(env));
  return names.some((name) => {
    const value = declared.get(name);
    return value !== undefined && (value !== "" || (environment.get(name) ?? "") !== "");
  });
}

/** Whether Sandcastle would pass a Claude Code token into the sandbox. */
export function hasClaudeToken(
  fileText: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return passesAny(CLAUDE_TOKEN_NAMES, fileText, env);
}

/** Whether Sandcastle would pass a Claude Code token, or a variable of its other sign-ins, into the sandbox. */
export function hasClaudeSignIn(
  fileText: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return hasClaudeToken(fileText, env) || passesAny(OTHER_CLAUDE_SIGN_INS, fileText, env);
}
