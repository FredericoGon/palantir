import type { AgentSettings } from "../roles.ts";

/** The settings a role uses on a ticket: a small ticket takes the role's small model when it has one. */
export function settingsForTicket(
  settings: AgentSettings,
  small: boolean | undefined,
): AgentSettings {
  if (!small || settings.smallModel === undefined) return settings;
  return { ...settings, model: settings.smallModel };
}
