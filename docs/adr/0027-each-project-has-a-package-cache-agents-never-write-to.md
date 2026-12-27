# Each project has a package cache that agents never write to

Every sandbox starts with no downloaded packages, so each one downloads the project's tools and libraries again: up to 350 MB and about 3 minutes for one project's check. The first command can pass an agent's command timeout, and agents have skipped tests because of it.

A project can now set `packageCache` to `true` in its Isengard config. Isengard then keeps a package cache for it on the developer's machine. A project that doesn't set it works exactly as before.

**Agents never write to the cache.** uv installed a package changed in its cache without a warning, and Maven compiled against one. If agents could write to the cache, one ticket could change the code that a later ticket, or a merge's check, runs. So each sandbox gets a copy of its own, unpacked before `setup` from files it can only read, and the copy goes away with the sandbox.

**Isengard fills the cache from the base branch, with no agent.** It runs the project's `setup` and `check` in a sandbox of its own and keeps what they downloaded, because some projects download their tools only when the check runs. The check's result doesn't matter here: a failing check still downloads packages. The code comes from the base branch, never from a ticket or feature branch.

**It fills the cache when a session needs one and there is none, or when the files that list the project's packages, or its `setup` or `check`, have changed on the base branch.** A change of sandbox counts too, because a package built for one may not work in another. Each fill starts from nothing and replaces the old cache only once it is complete. Old packages therefore never pile up, and no cleaning is needed.

**The cache never stops work.** If a fill fails, or its result is over 2 GB, Isengard warns and goes on with the previous cache, or with none. It doesn't try again until those files change or the developer deletes the cache's folder.

**It holds the download folders of uv, Maven, Gradle and npm, and nothing else.** Settings and sign-in files beside those folders are never kept. It works in `bwrap` and Docker. In any other sandbox, Isengard says that the setting has no effect and goes on without it.

## Considered options

- **One writable cache for all projects**: rejected because a ticket in one project could change what every other project runs.
- **One writable cache for each project**: rejected because a changed package could still reach a merge's check, which decides what is merged.
- **Mount the developer's own cache**: rejected because agents could change it, or read packages of other projects.
- **Install the tools in `setup`**: possible today. It avoids the timeout, but still downloads everything each time.
- **Let the project list the folders to keep**: rejected because a wrong path could keep a password or a sign-in.
- **On by default**: rejected for now. A fill takes time and disk space, and an upgrade should not start that unasked.
- **Refill after every merge**: rejected because most merges change no packages, and each fill runs the whole check.
- **Copy the cache file by file**: rejected because it took 140 seconds for uv's cache in Docker on Colima, longer than downloading it. Unpacking one archive took 1.6 seconds.

## Consequences

The first session after a package change starts later, by about the time of one `setup` and `check`. A package that a ticket adds is downloaded in each of its sandboxes until the ticket is merged and the cache is filled again. The disk holds one cache for each project that turns it on, and each running sandbox needs room for its copy.
