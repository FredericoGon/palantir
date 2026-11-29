# Isengard is the only thing that changes project state

Palantír never edits tickets, git, branches or sandboxes itself; every action it offers (start, stop, resume, answering a Question) is a call to Isengard. Palantír's server listens on localhost only, and pushes and pull requests follow Isengard's rules alone, so Palantír adds no new way to publish anything. This keeps one set of rules for changing a project, whether the action comes from a terminal, from Palantír or from `isengard watch`, and keeps Palantír a thin, replaceable interface.
