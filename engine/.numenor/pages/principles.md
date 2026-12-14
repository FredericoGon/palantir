# Principles

Judgement calls no tool checks. Rules a tool can check live in the tools: run `npm run check`.
Names come from the project's `CONTEXT.md`, never its `_Avoid_` synonyms.
For module design and domain language, use the `codebase-design` and `domain-modeling` skills; they are not repeated here.

## The dependency rule

The core never depends on the outside world (files, network, processes, frameworks); the outside world depends on the core. Import rules enforce the direction. You judge what belongs where.

## Stances

Where the sources disagree, the kit chooses ([docs/research/clean-code-architecture-principles.md](https://github.com/FredericoGon/numenor/blob/main/docs/research/clean-code-architecture-principles.md) §5).

1. **Deep modules over tiny functions.** A module hides much behind a small interface. Do not split a function only to shorten it. The size and complexity limits are a backstop, and tripping one means "explain or split", not "extract three helpers".
2. **Comments say why, never what.** Write a comment for a constraint, a trade-off or a surprise. If a comment restates the code, rename or delete. Public interfaces state invariants and error modes.
3. **Test first for behaviour changes, through public interfaces.** Write the failing test, make it pass, then tidy. Test what callers observe, never internal helpers, so a refactor breaks no test.
4. **Interfaces only where the core needs the outside world.** A port with one real adapter is fine, because the test's fake is the second. Pure in-process code gets no interface.

## Review questions

- Does a module answer to one actor? Split code that changes for different reasons.
- Does a function either return a result or change state, outside thin orchestration?
- Is a new variant a new implementation at an existing seam, not a new branch in core code?
- Do all implementations of a port honour one contract, with the same tests run against the real and the in-memory adapter?
- Does the core exchange plain data across ports?
- Is each external system reached through one translating module?
- Do tests exercise use cases without a server, a real database or a network?
