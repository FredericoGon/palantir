# Palantir

## Agent skills

### Issue tracker

Local markdown: specs and tickets live as files under `.scratch/<feature-slug>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary, recorded as a `Status:` line in each ticket: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Working on this repo

Privacy rules for this public repo, running Isengard here, and reviewing agents' pull requests. Read it before you commit, push or review. See `docs/agents/working-on-palantir.md`. Project lessons from past runs live in `docs/agents/lessons.md`; read them before writing code or running checks.

## Coding standards

The project's standards are in `engine/docs/coding-standards.md`, which links to the kit pages. Read it before you write code.

Run `npm run check` in `engine/` before you finish, and fix every failure it reports.

Never loosen the standard to make a check pass: do not edit `.numenor/`, grow a baseline, add an ignore or relax a rule. Do not run `numenor approve-loosening`; only a human decides to loosen.
