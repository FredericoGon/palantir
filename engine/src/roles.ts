import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AnalysisResult } from "./core/analysis.ts";
import { failedCommandsSection, type FailedCommandForPrompt } from "./core/base-check.ts";
import { commitKeyLine } from "./core/commit-key.ts";
import { glossaryContext, withGlossaryContext } from "./core/glossary.ts";
import { issuesDir, specPath } from "./core/ticket-paths.ts";
import type { Visibility } from "./publisher.ts";
import { ANSWERED_PLAN_STATUS, ANSWERED_STATUS, type Ticket } from "./tickets.ts";

export interface RunDetails {
  projectDir: string;
  ticketsDir: string;
  ticket: Ticket;
  baseBranch: string;
  /** The ticket's text on its branch, when it differs from the project folder's. */
  ticketText?: string;
  /** The project's check commands; when set, a ticket role's prompt names them. */
  check?: string[] | undefined;
  /** Whether the project configures Analysis; when true, coding roles are told Isengard runs it afterwards. */
  analysis?: boolean | undefined;
  /** The ticket key; when set, the prompt asks for it at the start of every commit message. */
  ticketKey?: string | undefined;
  /** The shared glossary's path as seen inside the sandbox; when set, the prompt tells the role where to read it. */
  glossary?: string | undefined;
  /** Whether the project's repository is public; tells a ticket's reviewer which private details to look for. Unknown counts as public. */
  visibility?: Visibility | undefined;
}

/** The prompt for a run that picks up after a Question was answered. */
export function buildAnswerPrompt(ticket: Ticket, question: number, glossary?: string): string {
  const base = ticket.plan
    ? `A human answered Question ${question} in the spec \`${ticket.path}\`, on branch \`${ticket.branch}\`. Read the answer under that Question, then continue the plan from where you stopped: write the tickets. Isengard changed the spec's status line to \`${ANSWERED_PLAN_STATUS}\` when it recorded the answer. Set the status line to \`planned\` whatever its current value is, then read the line back to check it. If you still cannot go on, ask a new Question.`
    : `A human answered Question ${question} in \`${ticket.path}\`, on branch \`${ticket.branch}\`. Read the answer under that Question in the ticket, then continue the ticket from where you stopped. Note your decisions under \`## Comments\`. Isengard changed the ticket's status line to \`${ANSWERED_STATUS}\` when it recorded the answer. Set the status line to \`done\` whatever its current value is, or to \`ready-for-human\` when only a human check remains, then read the line back to check it. If you still cannot go on, ask a new Question.`;
  return withGlossaryContext(base, glossary);
}

/** The prompt for the one fix-up run after the project's check failed; lists each failing command with the end of its output. */
export function buildCheckFixUpPrompt(ticket: Ticket, failures: readonly FailedCommandForPrompt[]): string {
  const lines = failedCommandsSection(failures);
  return [
    `Isengard ran the project's check on branch \`${ticket.branch}\` for \`${ticket.path}\` before opening the pull request, and these commands failed. The end of each output follows.`,
    ...lines,
    "Make the check pass: fix the cause, run the failing commands again, and commit. Do not loosen the project's standards to make a check pass: do not edit the standards' configuration, grow a baseline, add an ignore or relax a rule. Keep the ticket's status as it is when you finish, or ask a Question if you cannot go on.",
  ].join("\n\n");
}

export function buildAnalysisFixUpPrompt(ticket: Ticket, result: AnalysisResult): string {
  const findings = result.commands.flatMap(({ output }) => output ? [output] : []);
  return [
    `Isengard ran the project's analysis on branch \`${ticket.branch}\` for \`${ticket.path}\` before opening the pull request. The analyzer refused the change.`,
    ...findings,
    "Fix the cause of the findings and commit. Do not silence findings, exclude files or lower thresholds. Write tests that verify behaviour instead of merely executing lines. Isengard runs the analysis. Leave the ticket's status as it is when you finish. Ask a Question if a finding needs a human decision.",
  ].join("\n\n");
}

export function buildAnalysisAnswerPrompt(ticket: Ticket, question: number, glossary?: string): string {
  return withGlossaryContext(
    `A human answered Question ${String(question)} in \`${ticket.path}\` on branch \`${ticket.branch}\`. Read the answer and continue the analysis fix-up. Leave the ticket's restored status as it is when you finish. Ask a new Question if a decision still needs a human.`,
    glossary,
  );
}

export const PROVIDERS = ["claude-code", "codex", "copilot", "cursor", "opencode", "pi", "antigravity"] as const;
export type ProviderName = (typeof PROVIDERS)[number];

/** The agent settings a project may change for a role. Instructions are deliberately not among them (ADR 0002). */
export interface AgentSettings {
  provider: ProviderName;
  model: string;
  /** Antigravity's model from the other model group, used when the usual model's quota is low or used up. */
  secondModel?: string;
  /** The model for a small ticket; dropped when the project sets the role's model or the provider is not claude-code. */
  smallModel?: string;
  effort?: string;
  /** Tools the agent may use (claude-code only). */
  tools?: string[];
  /** MCP servers available to the agent, keyed by name (claude-code only). */
  mcpServers?: Record<string, unknown>;
}

export const ROLES_DIR = fileURLToPath(new URL("../roles", import.meta.url));

const SECTIONS = ["Purpose", "Inputs", "Steps", "Must never", "Done when", "When to ask a Question"];
const FRONT_MATTER_KEYS = ["provider", "model", "small-model", "effort"];
const INCLUDE_LINE = /^\{\{include ([^}]*)\}\}$/;

export class RoleFileError extends Error {}

export interface Role {
  name: string;
  /** The role's default agent settings, from its front matter. */
  defaults: AgentSettings;
  /** The role's text with its includes replaced. */
  text: string;
}

const bad = (file: string, problem: string): never => {
  throw new RoleFileError(`${file}: ${problem}`);
};

function readInclude(rolesDir: string, from: string, name: string, nested: boolean): string {
  const path = join(rolesDir, "shared", `${name}.md`);
  if (!existsSync(path)) return bad(from, `includes "${name}" but shared/${name}.md does not exist`);
  const text = readFileSync(path, "utf8").trimEnd();
  if (nested && text.split("\n").some((l) => INCLUDE_LINE.test(l.trim()))) {
    return bad(`shared/${name}.md`, "includes are one level deep; a shared file may not include another");
  }
  return text;
}

function parseRole(rolesDir: string, file: string): Role {
  const name = file.replace(/\.md$/, "");
  const raw = readFileSync(join(rolesDir, file), "utf8");
  const lines = raw.split("\n");
  if (lines[0] !== "---") return bad(file, "must start with front matter between --- lines");
  const end = lines.indexOf("---", 1);
  if (end === -1) return bad(file, "front matter is not closed with a --- line");
  const front: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    if (line.trim() === "") continue;
    const colon = line.indexOf(":");
    const key = colon === -1 ? "" : line.slice(0, colon).trim();
    if (!FRONT_MATTER_KEYS.includes(key)) {
      return bad(file, `unknown front matter key "${key || line.trim()}". Allowed keys: ${FRONT_MATTER_KEYS.join(", ")}`);
    }
    front[key] = line.slice(colon + 1).trim();
  }
  if (!(PROVIDERS as readonly string[]).includes(front.provider ?? "")) {
    return bad(file, `front matter "provider" must be one of: ${PROVIDERS.join(", ")}`);
  }
  if (!front.model) return bad(file, `front matter "model" is missing`);
  if ("effort" in front && !front.effort) return bad(file, `front matter "effort" is empty`);
  const defaults: AgentSettings = { provider: front.provider as ProviderName, model: front.model };
  if ("small-model" in front && !front["small-model"]) return bad(file, `front matter "small-model" is empty`);
  if (front["small-model"]) defaults.smallModel = front["small-model"];
  if (front.effort) defaults.effort = front.effort;

  const body = lines.slice(end + 1);
  const title = body.find((l) => l.trim() !== "");
  if (title !== `# Role: ${name}`) return bad(file, `the first line after the front matter must be "# Role: ${name}"`);
  const found = body.filter((l) => /^## /.test(l)).map((l) => l.slice(3).trim());
  const expected = SECTIONS.map((s) => `"## ${s}"`).join(", ");
  for (const section of SECTIONS) {
    if (!found.includes(section)) return bad(file, `missing section "## ${section}". Sections, in order: ${expected}`);
  }
  if (found.join("\n") !== SECTIONS.join("\n")) {
    return bad(file, `sections are misplaced or repeated: found ${found.map((s) => `"## ${s}"`).join(", ")}. Sections, in order: ${expected}`);
  }
  const text = body
    .map((line) => {
      const match = INCLUDE_LINE.exec(line.trim());
      return match ? readInclude(rolesDir, file, match[1]!.trim(), true) : line;
    })
    .join("\n")
    .trim();
  return { name, defaults, text: `${text}\n` };
}

let defaultRoles: Record<string, Role> | undefined;

/** Reads and checks every role file, failing with the file and the problem. */
export function loadRoles(rolesDir: string = ROLES_DIR): Record<string, Role> {
  if (rolesDir === ROLES_DIR && defaultRoles) return defaultRoles;
  const roles: Record<string, Role> = {};
  const files = existsSync(rolesDir) ? readdirSync(rolesDir).filter((f) => f.endsWith(".md")).sort() : [];
  for (const file of files) roles[file.replace(/\.md$/, "")] = parseRole(rolesDir, file);
  readInclude(rolesDir, "shared/retro.md", "retro", false);
  if (rolesDir === ROLES_DIR) defaultRoles = roles;
  return roles;
}

/** The short hash a run record carries for a role's assembled text. */
export const hashRoleText = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 12);

export const roleList = (roles: Record<string, Role>): string => Object.keys(roles).join(", ");

/**
 * The retro prompt: one text shared by every role, sent when a run's work ends, in the same agent session.
 * It is not part of any role's description (ADR 0002, ADR 0006).
 */
export function retroPrompt(rolesDir: string = ROLES_DIR): string {
  loadRoles(rolesDir);
  return readFileSync(join(rolesDir, "shared", "retro.md"), "utf8");
}

/** What the roles that leave the full check to Isengard are told about it. */
const LEAVE_CHECK_TO_ISENGARD =
  "Do not run these commands yourself, even if the project's guidance or the ticket tells you to run them before you finish: Isengard runs them once, after the last role. If they fail, Isengard gives the last role a check fix-up with the output; only then run the failing commands yourself. " +
  "Before you commit, run the fast checks on the files you changed (formatter, linter, type checker, and the baseline command when the project keeps one) and the tests that cover the change, and make them pass. Run a whole test suite only when you cannot tell which tests cover the change. ";

/** How each role treats the project's check; a role not listed runs the commands itself. */
const CHECK_RULES = new Map([
  [
    "implementer",
    LEAVE_CHECK_TO_ISENGARD +
      "If a criterion needs only the result of these commands, leave it unticked, say under `## Comments` that it waits for Isengard's check, and still mark the ticket done.",
  ],
  [
    "reviewer",
    LEAVE_CHECK_TO_ISENGARD +
      "Try the changed behaviour against real data where you can. " +
      'If the result of these commands is all a criterion still needs, mark it with `"checked": false` and `"waitsForCheck": true`, and keep the ticket done.',
  ],
]);

/** The Context line that tells a ticket role which commands Isengard runs before it opens the pull request. */
function checkLine(commands: string[], role: string): string {
  return [
    "Before it opens the pull request, Isengard runs these check commands, in order, from the repository root:",
    ...commands.map((c) => `- \`${c}\``),
    CHECK_RULES.get(role) ?? "Run them yourself and make them pass before you finish.",
  ].join("\n");
}

const ANALYSIS_ROLES = new Set(["implementer", "reviewer", "fixer", "merger"]);

/** The Context line that tells coding roles Isengard runs the project's analysis afterwards. */
function analysisLine(): string {
  return "After your work, Isengard runs the project's analysis to have a code analyzer judge the change. You cannot run it yourself, so follow the project's written standards, including any coverage target, from the start.";
}

const analysisLines = (role: string, analysis: boolean | undefined): string[] =>
  analysis === true && ANALYSIS_ROLES.has(role) ? [analysisLine()] : [];

const keyLines = (key: string | undefined): string[] => (key === undefined ? [] : [commitKeyLine(key)]);
const glossaryLines = (glossary: string | undefined): string[] =>
  glossary === undefined ? [] : [glossaryContext(glossary)];

/** The Context line that tells a ticket's reviewer which private details to look for; other roles get none. */
const privateDetailLines = (role: string, visibility: Visibility | undefined): string[] => {
  if (role !== "reviewer") return [];
  return visibility === "not-public"
    ? ["This project's repository is not public: when you look for private details, look for passwords and keys only."]
    : [
        "This project's repository is public, or its visibility could not be read: when you look for private details, look for passwords and keys, and also for names of people, other projects and work details.",
      ];
};

export function buildPrompt(role: string, details: RunDetails, rolesDir: string = ROLES_DIR): string {
  const roles = loadRoles(rolesDir);
  const instructions = roles[role]?.text;
  if (instructions === undefined) {
    throw new Error(`Unknown role "${role}". Available roles: ${roleList(roles)}`);
  }
  const { projectDir, ticketsDir, ticket, baseBranch } = details;
  const path = specPath(ticketsDir, ticket.feature);
  const spec = existsSync(join(projectDir, path))
    ? readFileSync(join(projectDir, path), "utf8")
    : "(this feature has no spec file)";
  if (ticket.plan) {
    return [
      instructions,
      "# Context",
      `You are planning the feature \`${ticket.feature}\`, on branch \`${ticket.branch}\` (cut from \`${baseBranch}\`). The input is a plan: the tickets go in \`${issuesDir(ticketsDir, ticket.feature)}/\`.`,
      "This branch becomes a pull request that a human reviews. Everything you commit here lands in that pull request.",
      ...keyLines(details.ticketKey),
      ...glossaryLines(details.glossary),
      `## The feature spec (\`${path}\`)`,
      details.ticketText ?? spec,
    ].join("\n\n");
  }
  const ticketText = details.ticketText ?? readFileSync(join(projectDir, ticket.path), "utf8");
  return [
    instructions,
    "# Context",
    `You are working on ticket \`${ticket.path}\`, on branch \`${ticket.branch}\` (cut from \`${baseBranch}\`).`,
    "This branch becomes a pull request that a human reviews. Everything you commit here lands in that pull request.",
    ...keyLines(details.ticketKey),
    ...(details.check ? [checkLine(details.check, role)] : []),
    ...analysisLines(role, details.analysis),
    ...privateDetailLines(role, details.visibility),
    ...glossaryLines(details.glossary),
    `## The ticket (\`${ticket.path}\`)`,
    ticketText,
    `## The feature spec (\`${path}\`)`,
    spec,
  ].join("\n\n");
}
