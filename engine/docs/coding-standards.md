# Coding standards

> Coding standards kit: [principles](../.numenor/pages/principles.md), [TypeScript](../.numenor/pages/typescript.md), [hexagonal pattern](../.numenor/pages/architecture/hexagonal.md). The rules below are this project's own. They never repeat what `npm run check` enforces.

## Strict TypeScript and ESLint

`engine/.numenor/tsconfig.json` (used by `npm run check`) enables `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`, while `engine/tsconfig.json` (used by `npm run typecheck` and ESLint's `projectService`) does not:

- Bracket-indexing a `Record<string, V>` (`record[key]`) is typed as `V` by ESLint (so `record[key]?.prop` or `record[key] ?? fallback` triggers `@typescript-eslint/no-unnecessary-condition`), yet typed as `V | undefined` by `npm run check`. Use `Map` lookups (`new Map(Object.entries(record)).get(key)`) or `Array.prototype.at(i)` so both agree on `V | undefined`.
- `npm run typecheck` does not catch `exactOptionalPropertyTypes` or `noUncheckedIndexedAccess` errors; check against `.numenor/tsconfig.json` (`npx tsc --noEmit -p .numenor/tsconfig.json`) before running the full `npm run check`.
