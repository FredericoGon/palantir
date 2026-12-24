/** Codex's default model, the same for every role: a small ticket gets no cheaper one. */
export const CODEX_DEFAULT_MODEL = "gpt-6.2-sol";

/** Codex's default reasoning effort, the same for every role. */
export const CODEX_DEFAULT_EFFORT = "medium";

/** The roles Codex has a default for; a project can change the model and the effort of each in its `providers` entry. */
export const CODEX_DEFAULT_ROLES: readonly string[] = [
  "implementer",
  "reviewer",
  "planner",
  "merger",
  "fixer",
];

/** Codex's default model and effort for a role, or undefined for a role it has no default for. */
export function codexDefaults(role: string): { model: string; effort: string } | undefined {
  if (!CODEX_DEFAULT_ROLES.includes(role)) return undefined;
  return { model: CODEX_DEFAULT_MODEL, effort: CODEX_DEFAULT_EFFORT };
}
