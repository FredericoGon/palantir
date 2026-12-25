import type { ProviderName } from "./roles.ts";
import type { Ticket } from "./tickets.ts";

/** A refusal over the choice of provider; the command line exits with code 2. */
export class ChoiceError extends Error {}

/** The tickets a session must ask about: the ones it takes, minus those resumed after a Question or continued from a pause. */
export function ticketsNeedingChoice(taken: readonly Ticket[]): Ticket[] {
  return taken.filter((t) => t.resume === undefined && t.pause === undefined);
}

/** Ordered providers to take turns among, starting with the next one, and why when reserves or none apply. */
export interface ProviderSuggestion {
  readonly providers: readonly ProviderName[];
  readonly reason?: string;
  /** True when reserve rules found that no listed provider can run now. */
  readonly noneAvailable?: true;
}

export interface SuggestProvidersInput {
  readonly providers: readonly ProviderName[];
  readonly reserveProviders: readonly ProviderName[];
  readonly lastUsed: string | undefined;
  /** Unavailability reason per provider; consulted only when `reserveProviders` is non-empty. */
  readonly unavailable?: ReadonlyMap<ProviderName, string> | undefined;
}

function rotatedProviders(providers: readonly ProviderName[], lastUsed: string | undefined): ProviderName[] {
  if (providers.length === 0) return [];
  const last = providers.findIndex((p) => p === lastUsed);
  const start = last === -1 ? 0 : (last + 1) % providers.length;
  return [...providers.slice(start), ...providers.slice(0, start)];
}

/** `<provider>: <reason>`, or the reason alone when it already names the provider; without a trailing full stop. */
export function describeProviderUnavailable(provider: ProviderName, detail: string | undefined): string {
  const text = (detail ?? "unavailable").trim().replace(/\.+$/, "");
  if (text === "") return `${provider}: unavailable`;
  const escaped = provider.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\b${escaped}\\b`, "i").test(text)) return text;
  return `${provider}: ${text}`;
}

function formatReserveReason(
  nonReserve: readonly ProviderName[],
  unavailable: ReadonlyMap<ProviderName, string>,
): string {
  const parts = nonReserve.map((p) => describeProviderUnavailable(p, unavailable.get(p)));
  return `Suggesting reserve: ${parts.join("; ")}.`;
}

function formatNoneAvailableReason(
  providers: readonly ProviderName[],
  unavailable: ReadonlyMap<ProviderName, string>,
): string {
  const parts = providers.map((p) => describeProviderUnavailable(p, unavailable.get(p)));
  return `No provider is available: ${parts.join("; ")}.`;
}

/**
 * Shared provider suggestion cycle and optional reason.
 * Without reserves, returns the listed providers rotated after `lastUsed` with no reason.
 * With reserves, rotates in configured order after `lastUsed` and omits ineligible providers:
 * prefers available non-reserve providers, falls back to available reserves with a reason naming
 * each non-reserve provider, and otherwise cycles non-reserve providers while noting none is available.
 */
export function suggestProviders(input: SuggestProvidersInput): ProviderSuggestion {
  const rotated = rotatedProviders(input.providers, input.lastUsed);
  const reserves = new Set(input.reserveProviders);
  if (reserves.size === 0) return { providers: rotated };
  const unavailable = input.unavailable ?? new Map<ProviderName, string>();
  const nonReserve = rotated.filter((p) => !reserves.has(p));
  const availableNonReserve = nonReserve.filter((p) => !unavailable.has(p));
  if (availableNonReserve.length > 0) return { providers: availableNonReserve };
  const availableReserve = rotated.filter((p) => reserves.has(p) && !unavailable.has(p));
  if (availableReserve.length > 0) {
    const blocked = input.providers.filter((p) => !reserves.has(p));
    return { providers: availableReserve, reason: formatReserveReason(blocked, unavailable) };
  }
  return {
    providers: nonReserve.length > 0 ? nonReserve : rotated,
    reason: formatNoneAvailableReason(input.providers, unavailable),
    noneAvailable: true,
  };
}

/** Expands an ordered provider cycle to `count` ticket assignments, repeating in order. */
export function assignFromCycle(cycle: readonly ProviderName[], count: number): ProviderName[] {
  const first = cycle.at(0);
  if (first === undefined || count <= 0) return [];
  return Array.from({ length: count }, (_, i) => cycle.at(i % cycle.length) ?? first);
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

export type ChoiceSubject = "tickets" | "plan";

export interface AskProvidersOptions {
  readonly reason?: string | undefined;
  readonly subject?: ChoiceSubject | undefined;
}

/** Reads the answer to the question: Enter accepts, a ticket's number (as listed) switches it, anything else is explained. */
export function parseAnswer(line: string, ticketCount: number, subject: ChoiceSubject = "tickets"): Answer {
  const text = line.trim();
  if (text === "") return { kind: "accept" };
  if (/^\d+$/.test(text)) {
    const number = Number(text);
    if (number >= 1 && number <= ticketCount) return { kind: "switch", index: number - 1 };
  }
  const message =
    subject === "plan"
      ? "Press Enter to accept, or type 1 to move the plan to the next provider."
      : `Press Enter to accept, or type a ticket's number (1-${ticketCount}) to move it to the next provider.`;
  return { kind: "invalid", message };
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

function choiceTexts(subject: ChoiceSubject): { readonly heading: string; readonly prompt: string } {
  if (subject === "plan") {
    return {
      heading: "Providers for the plan",
      prompt: "Enter accepts; 1 moves the plan to the next provider: ",
    };
  }
  return {
    heading: "Providers for the tickets",
    prompt: "Enter accepts; a ticket's number moves it to the next provider: ",
  };
}

function normalizeAskOptions(reasonOrOptions?: string | AskProvidersOptions): {
  reason?: string;
  subject: ChoiceSubject;
} {
  if (typeof reasonOrOptions === "string") return { reason: reasonOrOptions, subject: "tickets" };
  return {
    ...(reasonOrOptions?.reason !== undefined ? { reason: reasonOrOptions.reason } : {}),
    subject: reasonOrOptions?.subject ?? "tickets",
  };
}

/** Asks which provider each ticket (or plan) runs on, starting from the suggestion, until the human accepts. */
export async function askProviders(
  terminal: Terminal,
  providers: readonly ProviderName[],
  tickets: readonly Ticket[],
  suggestion: readonly ProviderName[],
  quotas: string,
  reasonOrOptions?: string | AskProvidersOptions,
): Promise<ProviderName[]> {
  const { reason, subject } = normalizeAskOptions(reasonOrOptions);
  const { heading, prompt } = choiceTexts(subject);
  const chosen = [...suggestion];
  terminal.print(quotas);
  if (reason) terminal.print(`\n${reason}`);
  for (;;) {
    terminal.print(`\n${heading} (${providers.join(", ")}):\n${formatChoice(tickets, chosen)}`);
    const answer = parseAnswer(await terminal.ask(prompt), tickets.length, subject);
    if (answer.kind === "accept") return chosen;
    if (answer.kind === "invalid") terminal.print(answer.message);
    else chosen[answer.index] = nextProvider(providers, chosen[answer.index]!);
  }
}
