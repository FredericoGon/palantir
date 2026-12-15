import type { ProviderName } from "./roles.ts";
import type { Ticket } from "./tickets.ts";

/** A refusal over the choice of provider; the command line exits with code 2. */
export class ChoiceError extends Error {}

/** The tickets a session must ask about: the ones it takes, minus those resumed after a Question or continued from a pause. */
export function ticketsNeedingChoice(taken: readonly Ticket[]): Ticket[] {
  return taken.filter((t) => t.resume === undefined && t.pause === undefined);
}

/**
 * Alternates through the listed providers, one per ticket, starting with the provider the latest ticket did not
 * use: the one after it in the list. With no earlier ticket, or one on a provider no longer listed, it starts with
 * the primary.
 */
export function suggest(providers: readonly ProviderName[], lastUsed: string | undefined, count: number): ProviderName[] {
  const last = providers.findIndex((p) => p === lastUsed);
  const start = last === -1 ? 0 : (last + 1) % providers.length;
  return Array.from({ length: count }, (_, i) => providers[(start + i) % providers.length]!);
}

/** The provider after `current` in the list, wrapping round. */
export function nextProvider(providers: readonly ProviderName[], current: ProviderName): ProviderName {
  return providers[(providers.indexOf(current) + 1) % providers.length]!;
}

/** The provider a ticket resumed after a Question goes on with, and why it starts fresh when it cannot resume. */
export function resumeProvider(
  providers: readonly ProviderName[],
  resume: { provider?: string } | undefined,
): { provider: ProviderName; staleReason?: string } {
  const primary = providers[0]!;
  const asked = resume?.provider;
  if (asked === undefined) return { provider: primary };
  const listed = providers.find((p) => p === asked);
  if (listed) return { provider: listed };
  return { provider: primary, staleReason: `the provider that asked (${asked}) is no longer listed; started fresh on ${primary}` };
}

export type Answer = { kind: "accept" } | { kind: "switch"; index: number } | { kind: "invalid"; message: string };

/** Reads the answer to the question: Enter accepts, a ticket's number (as listed) switches it, anything else is explained. */
export function parseAnswer(line: string, ticketCount: number): Answer {
  const text = line.trim();
  if (text === "") return { kind: "accept" };
  if (/^\d+$/.test(text)) {
    const number = Number(text);
    if (number >= 1 && number <= ticketCount) return { kind: "switch", index: number - 1 };
  }
  return {
    kind: "invalid",
    message: `Press Enter to accept, or type a ticket's number (1-${ticketCount}) to move it to the next provider.`,
  };
}

/** The list shown above the question: each ticket numbered with its provider. */
export function formatChoice(tickets: readonly Ticket[], chosen: readonly ProviderName[]): string {
  return tickets.map((t, i) => `  ${i + 1}. ${t.id}  ${chosen[i]}  ${t.title}`).join("\n");
}

export interface Terminal {
  print: (line: string) => void;
  /** Shows the prompt and returns the line typed. */
  ask: (prompt: string) => Promise<string>;
  /** Gives up a question still waiting for a line, so that the process can end. */
  close?: () => void;
}

/** Asks which provider each ticket runs on, starting from the suggestion, until the human accepts. */
export async function askProviders(
  terminal: Terminal,
  providers: readonly ProviderName[],
  tickets: readonly Ticket[],
  suggestion: readonly ProviderName[],
  quotas: string,
): Promise<ProviderName[]> {
  const chosen = [...suggestion];
  terminal.print(quotas);
  for (;;) {
    terminal.print(`\nProviders for the tickets (${providers.join(", ")}):\n${formatChoice(tickets, chosen)}`);
    const answer = parseAnswer(await terminal.ask("Enter accepts; a ticket's number moves it to the next provider: "), tickets.length);
    if (answer.kind === "accept") return chosen;
    if (answer.kind === "invalid") terminal.print(answer.message);
    else chosen[answer.index] = nextProvider(providers, chosen[answer.index]!);
  }
}
