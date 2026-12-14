# TypeScript

Only what the presets (ESLint with typescript-eslint, Prettier, `tsc`, dependency-cruiser) do not check. Reasons: [docs/research/typescript-expo-nextjs-standards.md](https://github.com/FredericoGon/numenor/blob/main/docs/research/typescript-expo-nextjs-standards.md).

## Types and data

- Model data as `readonly` types (`readonly` fields, `ReadonlyArray`, `as const` unions or enums) with named fields. Do not pass loose objects or tuples between modules.
- Parse and validate external data once, at the adapter, into those types. The core trusts its types and does not re-check them. Type `JSON.parse` and `catch` results as `unknown` and narrow them there.
- Write ports as `interface`s owned by the core. Adapters satisfy them structurally, with no base class to inherit.
- Prefer a narrow type over `any`. Do not cast with `as` to silence the compiler; narrow instead. Where a suppression is unavoidable, name the rule and give the reason on the same line: `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- reason` or `// @ts-expect-error reason`, never `@ts-ignore`, `@ts-nocheck` or a bare disable. A new suppression is a loosening a human approves.

## Errors

- Core code throws errors named for the domain (`PaymentDeclined extends Error`), not for the mechanism.
- An adapter catches its library's errors and throws the core's. A caller of a port never sees a Node `ENOENT` or an HTTP library's error.
- Catch an error only where you can do something about it. Add context when rethrowing, using `new Error(message, { cause: error })`.

## Design

- Pass collaborators in through the constructor or function arguments. A module-level singleton or global state is a hidden dependency.
- Prefer composition over inheritance. Inherit only to implement an `interface` or an error hierarchy.
- Export a small, deliberate public surface: only what other modules use.
- A function takes plain values, not the whole config object or request when it uses one field.

## Tests

- Test names state the behaviour: `declined card leaves order unpaid`.
- Use a hand-written in-memory fake of a port before module mocks. Mocking a module ties a test to the code's imports, so a refactor breaks it.
- Build test data with small helpers in the test, not a shared fixture that hides what the test depends on.
- Use `it.each` for inputs of one behaviour. Do not table different behaviours into one test.
