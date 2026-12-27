/** Paths relative to the project root, with slash separators for records and Git. */
export function featureDir(ticketsDir: string, feature: string): string {
  return `${ticketsDir}/${feature}`;
}

export function specPath(ticketsDir: string, feature: string): string {
  return `${featureDir(ticketsDir, feature)}/spec.md`;
}

export function issuesDir(ticketsDir: string, feature: string): string {
  return `${featureDir(ticketsDir, feature)}/issues`;
}

export function ticketPath(ticketsDir: string, feature: string, file: string): string {
  return `${issuesDir(ticketsDir, feature)}/${file}`;
}
