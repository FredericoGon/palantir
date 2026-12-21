# Spec: Haiku for small tickets, Opus for the rest

**Status:** planned

Idea #40. It replaces the idea's judge model with a fixed rule. It uses the terms Role, Role file, Provider, Planner, Ticket and Run record in `CONTEXT.md`.

## Problem Statement

Every Claude Code implementer run uses Sonnet, whatever the ticket. A developer who wants a cheaper model on tiny tickets, or a stronger one on the others, has to change the project's configuration between runs.

## Solution

A ticket can carry a `Size: small` line. The implementer runs on Haiku when it does, and on Opus when it does not. The planner writes the line, and the developer can add or remove it while reviewing the tickets.

**Small means at most 150 changed lines** (added plus deleted, tests included; lockfiles, generated files and `.scratch/` left out).

## User Stories

1. As a developer, I want small tickets to run on Haiku and all others on Opus, so that I don't choose a model per ticket.
2. As a developer, I want the planner to mark small tickets, so that the rule works without extra effort from me.
3. As a developer, I want to add or remove the `Size: small` line myself, so that I can correct the planner, or retry a small ticket on Opus.
4. As a developer, I want a model set in my project's configuration to win over the rule, so that my choice is never overridden.

## Implementation Decisions

- **Ticket format:** an optional `**Size:** small` line, after `**Status:**`. It is read like the other fields, ignoring case. A missing line or any other value means "not small", so existing tickets need no change.
- **Role file:** the implementer's front matter becomes `model: opus` and gains an optional new key, `small-model: haiku`. Any role file may use the key; only the implementer does.
- **Choosing the model:** a role with a `small-model` uses it on a small ticket. Every place that needs the model must get the same answer: the agent that runs, the quota readings and the run record. That covers `settingsFor` and `modelForRole` in `engine/src/session.ts`, and the caller in `engine/src/answer.ts`.
- **Project configuration wins:** a `model` set for the implementer, in `agents` or in a provider's entry, applies to every ticket and turns the rule off. There is no new configuration key.
- **Other providers:** unchanged. Antigravity keeps its own default models, and the rule never applies to it.
- **Other roles:** the reviewer stays on Sonnet; the planner, merger and fixer stay on Opus.
- **Planner:** `engine/roles/planner.md` tells it to write the line only when it expects at most 150 changed lines, tests included, and to leave it out when unsure. `engine/roles/reviewer.md` accepts the line in a ticket's format.
- **Docs:** `engine/README.md` describes the line, the limit, the new key and how to turn the rule off.

### Why 150 lines

A trial ran 11 of this repo's merged tickets on each model, twice. Its small tickets changed 72 to 131 lines and its medium ones started at 168, so 150 falls in the gap. In this repo, 28 of 102 merged tickets changed 150 lines or fewer.

A limit on the ticket's word count was considered, because it needs no new line. It was rejected: of the 17 tickets of 200 words or fewer, 14 were small, but it misses half of the small tickets, and planned tickets are now usually longer than that.

The trial does not prove which model is better. The rule is the developer's choice, and is cheap to undo.

## Testing Decisions

- Through `run` in the engine tests, with a fake agent: a small ticket uses Haiku; a ticket with no line, or an unknown size, uses Opus; a configured implementer model wins on both; an Antigravity ticket keeps its own model.
- The run record and the quota reading name the model that ran, including after an answered Question.
- Role files: `small-model` is accepted, and an empty one is refused.
- Update existing tests that expect `sonnet` as the implementer's default.
- By eye: whether the planner's `Size: small` marks match the real change sizes, over the next few planned features.

## Out of Scope

- A judge model, a confidence score or a shadow mode.
- More sizes, or a configurable limit.
- Moving a failed small ticket to Opus automatically: the developer removes the line and retries.
- Showing the size in Palantír, which already shows each run's model.
- Saving sizes in run records (idea #23).

## Release and Upgrades

Ships in the next minor version of Isengard. The release notes must say that the default implementer changes from Sonnet to Opus, and that setting `agents.implementer.model` to `sonnet` keeps the old behaviour.
