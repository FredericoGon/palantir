# 08: Tell the retro and the fixer never to write private details

**What to build:** the roles that commit after the reviewer has looked are told never to write a private detail. See the spec's "Private details" (last point) and ADR 0025's consequences.

- A new `engine/roles/shared/private-details.md` holds the rule "never write a private detail in anything you commit or that Isengard publishes", worded so it makes sense on its own and uses the term **Private detail** from `CONTEXT.md`.
- `engine/roles/fixer.md` includes it with `{{include private-details}}` (the include syntax in `engine/src/roles.ts`), in the section where it fits best (such as "Must never").
- `engine/roles/shared/retro.md` is itself a shared file and can't include another (`roles.ts` refuses nested includes), so it gets the same sentence written out.
- A test in `engine/test/role-files.test.ts` fails when the sentence in `retro.md` and the one in `shared/private-details.md` differ.
- It is an instruction only: nothing checks what the retro or the fixer commit.

Covers story 24.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Size:** small

- [ ] `engine/roles/shared/private-details.md` exists with the rule
- [ ] The fixer's assembled role text contains the rule
- [ ] `engine/roles/shared/retro.md` contains the same sentence
- [ ] `engine/test/role-files.test.ts` checks the fixer's text holds the rule and that the retro's sentence matches the shared file; `npm run check` passes in `engine/`

## Comments

- The role hashes (`roleHash`) of the fixer and the retro prompt change; that is expected.
