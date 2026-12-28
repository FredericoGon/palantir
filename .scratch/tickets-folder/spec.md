# Spec: a project chooses the folder for its specs and tickets

**Status:** planned

It builds on ADR 0005 (Palantír shows Isengard's own account), ADR 0008 (a watch works from its own checkout) and ADR 0010 (only a human starts the planner). It uses the terms Feature, Ticket, Ready ticket and Feature branch in `CONTEXT.md`. It comes from idea #196.

## Problem Statement

Isengard looks for specs and tickets in `.scratch/`, and nowhere else. A project that keeps them in another folder can't use Isengard without changing its code. One developer already does: they carry a local patch to every new version by hand.

The folder's name is also written out separately in about eight source files, so a change to it is easy to get half right.

## Solution

A project adds one line to its Isengard config, `ticketsDir`, that names the folder. Isengard and Palantír both use it. A project without the setting keeps `.scratch/` and works exactly as before.

## User Stories

1. As a developer, I name the folder once in the project's config, so that every command finds my specs and tickets there.
2. As a developer, I am told when the config loads that a folder outside the project can't be used, and why.
3. As a developer, I read the real folder in every message, prompt and pull request, not `.scratch/`.
4. As a developer, I open specs and tickets from Palantír, whichever folder they are in.
5. As a developer, I can trust that Palantír's page opens Markdown files from that folder only.
6. As a developer whose project doesn't set it, I notice no change.
7. As a maintainer, I change where tickets live in one place in the code.

## Implementation Decisions

### 1. One place for the path

- `Config` in `engine/src/config.ts` gets a `ticketsDir` field that always has a value, `.scratch` by default.
- A new module in `engine/src/core/` builds every path below it, from `ticketsDir` and a feature's name: the feature's folder, its spec, its `issues` folder and a ticket file. It returns paths relative to the project, with `/`, as the records and pull requests hold them today. Callers join them to a checkout's folder.
- No other source file writes the folder's name in code. These do today: `roles.ts`, `answer.ts`, `overview.ts`, `retry.ts`, `plan.ts`, `tickets.ts`, `adapters/finish.ts` and `adapters/chat.ts`. `adapters/feature-state.ts` and the `tickets` command in `cli.ts` don't write it, but call functions that will need the value.

### 2. The setting

- **New optional key `ticketsDir`** in `.isengard/config.json`: a non-empty string, such as `"docs/tickets"`. `config.local.json` replaces it, as it does every other key.
- **The folder is always inside the project.** Agents tick a ticket's boxes and commit it on their own branch, together with the code, and Isengard reads its status from that branch. A folder in another repo can't work that way.
- Refused when the config loads, with a message that says why: another type or an empty string; an absolute path; a path with a `..` part, an empty part (`a//b`) or an inner `.` part (`a/./b`); one with a backslash or a control character; one that means the project folder itself, such as `.`; and one that is `.git` or `.isengard`, or lies inside them.
- `./docs/tickets/` means the same as `docs/tickets`. Isengard keeps the short form, so that every path it writes has one spelling.
- A folder's name may hold characters that Git treats as a pattern in a path, such as `[`. Isengard stages a ticket's path literally (`git --literal-pathspecs`), so that it never stages another file.
- Loading the config doesn't check that the folder exists. A project with no folder has no features, as today.
- The folder must be committed, not ignored by Git, and must not be a symbolic link. The README says so; Isengard doesn't check it.

### 3. The layout below it

Only the top folder changes. Below it the layout stays: `<feature>/spec.md` and `<feature>/issues/<NN>-<slug>.md`.

### 4. What Isengard says and records

- Prompts, messages, pull request texts and `ticketPath` in the run records use the project's folder. So do `specPath` and `path` in `isengard tickets --json`, whose schema doesn't change.
- `engine/roles/planner.md` names `.scratch/` once, where it says which files don't count towards a small ticket. It says "the specs and tickets" instead. The other role files don't name the folder. This is the one text that changes for every project, also without the setting.
- Records written before a project changed the setting keep their old paths. They are history and aren't rewritten.

### 5. Palantír

- `/file` in `server.mjs` serves Markdown files from the project's own folder instead of a fixed `.scratch/`. It reads `ticketsDir` from the project's `.isengard/config.json`, with `config.local.json` on top.
- It applies the same rules as Isengard. With a value that Isengard refuses, or a config file that can't be read, isn't valid JSON or isn't an object, `/file` answers with an error and serves nothing. Only a missing file, or a missing key, means the default. It doesn't fall back to `.scratch/`, and it never serves the whole project.
- Every check on the path stays: relative, no `..`, `.md` only, and the real path, with links followed, inside the real folder. In addition, the folder's own real path must be strictly inside the project's and not in its `.git` or `.isengard`, and the real file must be an ordinary file that ends in `.md`.
- `/file` reads the project's main checkout, as today. A ticket that exists only in a watch's own checkout still can't be opened.
- `index.html` already shows the paths it is given, so it doesn't change.

### 6. Documentation

`engine/README.md` describes the key, its rules, and how to move a project that already has tickets: finish or merge what is running, move the folder and set the key in one commit, then start again. A ticket branch cut before the move still has its ticket at the old path.

## Testing Decisions

The main seam is the commands, as in the existing engine tests: a throwaway Git repo with fake agents and a fake publisher.

- **One place for the path:** the existing tests pass unchanged, apart from tests that call a function whose parameters changed. The new module has tests of its own.
- **Setting:** each refused value above, the short form, and the local file replacing the committed value.
- **Commands with another folder,** nested (`docs/tickets`): `tickets`, `run`, `plan`, `answer` on a ticket and on a spec, `retry`, `fix`, `merge`, `chat`, `finish`, and a watch's own checkout. Each finds the ticket or spec there, and nothing it writes or prints names `.scratch`.
- **A project with both folders:** only the one it set counts.
- **Palantír:** a spec and a ticket are served from the other folder; `.scratch/` is then refused; each invalid setting and each broken config file serves nothing; a link out of the folder, and a folder that is itself a link out of the project, are refused.

## Out of Scope

- Specs or tickets in another repo, or in an issue tracker.
- Another layout below the folder, or other file names.
- Moving a project's existing files.
- Changing the folder that Palantír's own repo uses.

## Release and Upgrades

Ships in a minor version of Isengard. No project needs a config change. A project that sets the key needs the new version on every machine that runs it, because older versions refuse unknown keys. It also needs a Palantír that has ticket 04 to open its files.
