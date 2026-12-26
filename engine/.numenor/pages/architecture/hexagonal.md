# Hexagonal pattern

Three layers (the top-level package `myapp` in Python, `src/` in TypeScript, `com.myapp.{core,adapters.<system>,entrypoints}` in Java), recorded in the project's adoption ADR. The layer rules (import-linter, dependency-cruiser, ArchUnit) enforce the direction `entrypoints` → `adapters` → `core`. This page says what belongs where. Reasons: [docs/research/clean-code-architecture-principles.md](https://github.com/FredericoGon/numenor/blob/main/docs/research/clean-code-architecture-principles.md) §4.3.

## Layers

**`core`**: the domain and its use cases, plus the ports.

- Plain data types, business rules, use cases written as functions or small classes.
- A **port** is a `Protocol` (Python) or an `interface` (TypeScript, Java) the core defines for something it needs from outside: storage, a clock, a payment service, the filesystem.
- No I/O, no framework, no environment variables. Time, randomness and files arrive through a port.
- Imports only the standard library and other core modules.

**`adapters`**: one module per external system (`filesystem`, `payments_api`).

- Each implements one or more core ports with the real library.
- It translates both ways: external formats into core types, library errors into core errors. Nothing library-shaped leaves the module.
- Holds no business rule. If you write an `if` about the domain here, it belongs in core.
- Never imports `entrypoints`.

**`entrypoints`**: the CLI, web handlers or jobs.

- Parse arguments, build the adapters, pass them to a use case, turn the result into output and an exit code.
- Holds no logic worth testing alone. Test the use case instead.

## How a port and an adapter meet

1. The use case in core declares what it needs: `def place_order(order, payments: PaymentPort) -> Receipt`.
2. The adapter provides a class that matches `PaymentPort` using the real client.
3. The entrypoint is the only place that names both: it creates the adapter and calls the use case.
4. Tests give the use case an in-memory fake. That fake is the second implementation which justifies the port. Run the same contract tests against the fake and the adapter, so the two do not drift.

Add a port only when a second implementation exists, the test fake counting as one. Keep the number of ports small.

## Moving a legacy module into the layers

A legacy module sits outside the layers and is listed in `numenor.json`. Pay it down one module per change:

1. Read its imports and callers. Sort its code into rules, I/O and wiring.
2. Write a test for its observable behaviour through the interface callers use. Make it pass before moving anything.
3. Move rules into `core`, and each external system into one module in `adapters`. Put wiring in `entrypoints`. Define the ports the core needs and keep them narrow.
4. Update callers. Delete the old module. Run `npm run check` and fix what it reports.
5. Run `numenor baseline --shrink`. It removes the module's now-stale entries from the baselines. Commit the removal with the move.

Never move a module in the same change as a behaviour change, and never edit `numenor.json` by hand to add a legacy module.
