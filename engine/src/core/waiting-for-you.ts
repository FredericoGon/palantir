interface ListedTicket {
  readonly id: string;
  readonly state: string;
  readonly status: string;
  readonly blockedBy: readonly string[];
}

export interface WaitingTicket {
  readonly id: string;
  readonly holdsUp: readonly string[];
}

export function hasHumanStatus(ticket: ListedTicket): boolean {
  return (
    ticket.state === "not-for-agent" &&
    (ticket.status === "ready-for-human" || ticket.status === "needs-triage")
  );
}

const waitingStates = new Set([
  "waiting-for-answer",
  "awaiting-review",
  "check-failed",
  "branch-kept",
]);

function unfinishedDependents(tickets: readonly ListedTicket[]): Map<string, string[]> {
  const dependents = new Map<string, string[]>();
  for (const ticket of tickets) {
    if (ticket.status === "done" || ticket.status === "wontfix") continue;
    for (const blocker of ticket.blockedBy) {
      const ids = dependents.get(blocker) ?? [];
      ids.push(ticket.id);
      dependents.set(blocker, ids);
    }
  }
  return dependents;
}

function heldUpBy(
  id: string,
  dependents: ReadonlyMap<string, readonly string[]>,
): ReadonlySet<string> {
  const visited = new Set([id]);
  // Set iteration includes newly visited tickets, so every reachable ticket is expanded once.
  for (const blocker of visited) {
    for (const dependent of dependents.get(blocker) ?? []) visited.add(dependent);
  }
  visited.delete(id);
  return visited;
}

/** Tickets arrive in full list order. blockersDone contains human-status tickets whose blockers are done on the base. */
export function ticketsWaitingForYou(
  tickets: readonly ListedTicket[],
  blockersDone: ReadonlySet<string>,
): WaitingTicket[] {
  const dependents = unfinishedDependents(tickets);
  const ids = tickets.map(({ id }) => id);
  return tickets
    .filter(
      (ticket) =>
        waitingStates.has(ticket.state) || (hasHumanStatus(ticket) && blockersDone.has(ticket.id)),
    )
    .map(({ id }) => {
      const held = heldUpBy(id, dependents);
      return { id, holdsUp: ids.filter((other) => held.has(other)) };
    })
    .sort((a, b) => b.holdsUp.length - a.holdsUp.length);
}
