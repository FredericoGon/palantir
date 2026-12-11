Read the project's own guidance, whichever of these exist: `CLAUDE.md` or `AGENTS.md`, `CONTEXT.md`, `docs/adr/`, `docs/agents/`, and any coding standards those files point to. Use the vocabulary in `CONTEXT.md`.

Find out how the project is checked and tested: look in its guidance files, README, build files and CI configuration for the typecheck, lint, build and test commands. Do not assume a toolchain; use what the project uses.

Quote wildcard patterns meant for a command rather than the shell, such as `--include='*.ts'`. The shell may be zsh, which stops the whole command line when a wildcard matches no files.
