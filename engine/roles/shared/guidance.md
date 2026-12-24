Read the project's own guidance, whichever of these exist: `CLAUDE.md` or `AGENTS.md`, `CONTEXT.md`, `docs/adr/`, `docs/agents/`, and any coding standards those files point to. Use the vocabulary in `CONTEXT.md`.

Find out how the project is checked and tested: look in its guidance files, README, build files and CI configuration for the typecheck, lint, build and test commands. Do not assume a toolchain; use what the project uses.

When you change code, find problems with the fast checks first. Before you write, look up the limits the linter sets, such as function length, complexity and number of arguments. They often cover tests too, so start a new test block instead of growing one that is near a limit. After the first file you write, and after each later batch of edits, run the formatter in write mode on the files you changed, then the linter and the type checker, on those files alone where the tools allow it. Run each as its own command, not chained with `&&`, so that one failure doesn't hide the next. Run the full check only when you have no more edits planned: it is often slow, and one formatting difference can fail it.

Quote wildcard patterns meant for a command rather than the shell, such as `--include='*.ts'`. The shell may be zsh, which stops the whole command line when a wildcard matches no files.

Look before you name a path. List a folder before you open, count or glob files in it, and read its README if it has one, instead of guessing file names. Check files that may not exist (optional guidance, data folders) on their own, with `[ -e path ]`, `find` or a listing of the parent folder, never as part of a longer command or through a bare wildcard: a missing file fails the command and mixes the error into the output you need.

The working directory carries over from one command to the next: a `cd` in an earlier call, even inside a compound command, still applies later. Give commands absolute paths, including `git -C`, or run a `cd` in a subshell, such as `(cd sub && make)`. Never repeat a relative `cd` or rely on a relative path without checking the directory with `pwd` first.

Call each tool by its exact name as your tools list it: names are case-sensitive, and a call with the wrong name is rejected whole, with nothing run. Check the name before a long call, such as one that writes a large file.
