import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { serverPort } from "./server-ready.mjs";

const server = fileURLToPath(new URL("../server.mjs", import.meta.url));
const realInbox = new URL("./fixtures/retros/isengard-home/lessons/inbox/", import.meta.url);
const realLessons = [
  {
    file: "2026-12-08-implementer-copy-test-fixtures-from-real-output-and-run-agains.md",
    title: "Copy test fixtures from real output and run against real data before calling a ticket done",
    kind: "role-lesson",
    date: "2026-12-08T12:00:00.000Z",
  },
  {
    file: "2026-12-08-implementer-the-retro-marks-avoidable-failed-commands-as-expec.md",
    title: "The retro marks avoidable failed commands as expected",
    kind: "role-lesson",
    date: "2026-12-08T14:45:00.000Z",
  },
];

async function lessonServer(t, { defaultHome = false, copyInbox = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "palantir-whats-next-lessons-"));
  let child;
  t.after(async () => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const home = join(dir, "home");
  const agentHome = defaultHome ? join(home, ".isengard") : join(dir, "isengard-home");
  const inbox = join(agentHome, "lessons", "inbox");
  const config = join(dir, "palantir.config.json");
  const projects = join(dir, "projects");
  const repo = join(projects, "project-a");
  const bin = join(dir, "bin");
  await mkdir(home);
  await mkdir(repo, { recursive: true });
  await mkdir(bin);
  if (copyInbox) await cp(realInbox, inbox, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/dev-alder/project-a.git"], { cwd: repo });
  await writeFile(join(bin, "gh"), `#!/bin/sh
case "$1" in
  api) printf '%s\\n' dev-alder ;;
  pr|issue) printf '%s\\n' '[]' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });

  const setSession = (sessionLessons) => writeFile(config, JSON.stringify({ whatsNext: true, sessionLessons }));
  await setSession(undefined);
  const env = {
    ...process.env,
    HOME: home,
    ISENGARD_HOME: agentHome,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    PORT: "0",
    PROJECTS_DIR: projects,
    PALANTIR_CONFIG: config,
  };
  if (defaultHome) delete env.ISENGARD_HOME;
  child = spawn(process.execPath, [server], { env, stdio: ["ignore", "pipe", "inherit"] });
  const port = await serverPort(child);
  return {
    home,
    inbox,
    setSession,
    read: async () => {
      const response = await fetch(`http://127.0.0.1:${port}/whats-next`);
      assert.equal(response.status, 200);
      return response.json();
    },
  };
}

async function snapshot(folder) {
  const files = await readdir(folder, { withFileTypes: true });
  return Promise.all(files.filter((file) => file.isFile()).sort((a, b) => a.name.localeCompare(b.name))
    .map(async ({ name }) => [name, await readFile(join(folder, name), "utf8")]));
}

test("GET /whats-next reads real Isengard lessons and resolves session title, date and kind fallbacks", async (t) => {
  const { home, inbox, setSession, read } = await lessonServer(t);
  const folder = join(home, "session-lessons");
  await mkdir(join(folder, "nested.md"), { recursive: true });
  await writeFile(join(folder, "nested.md", "ignored.md"), "# Ignored");
  await writeFile(join(folder, "ignored.txt"), "# Ignored");
  await writeFile(join(folder, "a.md"), [
    "---", 'summary: "Review: \\"the plan\\" #2" # Keep the more specific title', 'started: "2026-01-18T10:30:00+02:00"', 'kind: "review"',
    "---", "# Later title", "- 2026-01-01 An older date that loses to front matter",
  ].join("\r\n"));
  await writeFile(join(folder, "b.md"), [
    "---", "summary: Review#2 # Follow-up session", "started: 2026-01-18T09:00:00Z # UTC", "kind: review",
    "---", "# Heading that loses to front matter",
  ].join("\n"));
  await writeFile(join(folder, "c.md"), [
    "---", 'summary: " "', "started: 2026-02-30", 'kind: ""', "---",
    "### First heading", "# Second heading", "A note from 2026-01-01.",
    "- 2026-01-15: First dated line", "2026-01-10 Later dated line",
  ].join("\n"));
  await writeFile(join(folder, "d.md"), "1. 2026-01-16T08:30:00Z: A dated entry\n");
  await writeFile(join(folder, "e.md"), "A note from 2026-01-01.");
  await writeFile(join(folder, "f.md"), "---\nkind: planning\nstarted: 2026-01-14\n---\n");
  await writeFile(join(folder, "g.md"), "---\nkind: planning\n---\n2026-01-14T01:00:00+02:00 A dated entry\n");
  const before = await Promise.all([snapshot(folder), snapshot(inbox)]);
  await setSession({ folder: "~/session-lessons", command: "/review-sessions" });
  const { lessons } = await read();
  assert.ok(lessons, "the response includes the lessons section");
  assert.deepEqual(lessons.session, {
    count: 7,
    kinds: [{ kind: "other", count: 3 }, { kind: "planning", count: 2 }, { kind: "review", count: 2 }],
    mostCommonKind: "other",
    oldestAt: "2026-01-14T01:00:00+02:00",
    items: [
      { file: "a.md", title: 'Review: "the plan" #2', kind: "review", date: "2026-01-18T10:30:00+02:00" },
      { file: "b.md", title: "Review#2", kind: "review", date: "2026-01-18T09:00:00Z" },
      { file: "c.md", title: "First heading", kind: "other", date: "2026-01-15" },
      { file: "d.md", title: "d", kind: "other", date: "2026-01-16T08:30:00Z" },
      { file: "e.md", title: "e", kind: "other", date: null },
      { file: "f.md", title: "f", kind: "planning", date: "2026-01-14" },
      { file: "g.md", title: "g", kind: "planning", date: "2026-01-14T01:00:00+02:00" },
    ],
    command: "/review-sessions",
    warning: null,
    error: null,
  });
  assert.deepEqual(lessons.agent, {
    count: 2,
    kinds: [{ kind: "role-lesson", count: 2 }],
    mostCommonKind: "role-lesson",
    oldestAt: "2026-12-08T12:00:00.000Z",
    items: realLessons,
    command: "/lesson-review",
    note: "Run this command in a chat in Palantír's own repo.",
    warning: null,
    error: null,
  });
  assert.deepEqual(await Promise.all([snapshot(folder), snapshot(inbox)]), before);
});

test("GET /whats-next reloads session settings and keeps projects and the inbox available on invalid settings", async (t) => {
  const { home, setSession, read } = await lessonServer(t, { defaultHome: true });
  const initial = await read();
  assert.ok(initial.lessons, "the response includes the lessons section");
  assert.equal(initial.lessons.session, null);
  assert.deepEqual(initial.lessons.agent.items, realLessons);
  assert.deepEqual(initial.projects.map(({ name }) => name), ["project-a"]);

  const folder = join(home, "empty");
  await mkdir(folder);
  for (const invalid of [null, [], 42, "text", {}, { folder }, { command: "/review" },
    { folder: 42, command: "/review" }, { folder: " ", command: "/review" },
    { folder, command: [] }, { folder, command: " " }]) {
    await setSession(invalid);
    const updated = await read();
    assert.deepEqual(updated.lessons.session, {
      error: "Set sessionLessons in palantir.config.json to an object with a non-empty folder and command.",
    });
    assert.deepEqual(updated.lessons.agent, initial.lessons.agent);
    assert.deepEqual(updated.projects, initial.projects);
  }
  await setSession({ folder, command: "/review-empty" });
  const updated = await read();
  assert.deepEqual(updated.lessons.session, {
    count: 0, kinds: [], mostCommonKind: null, oldestAt: null, items: [],
    command: "/review-empty", warning: null, error: null,
  });
  await setSession(undefined);
  assert.equal((await read()).lessons.session, null);
});

test("GET /whats-next warns about a missing or unreadable session folder and treats a missing inbox as empty", async (t) => {
  const { home, setSession, read } = await lessonServer(t, { copyInbox: false });
  const missing = join(home, "missing");
  const file = join(home, "file.md");
  await writeFile(file, "# File");
  for (const folder of [missing, file]) {
    await setSession({ folder, command: "/review" });
    const { lessons } = await read();
    assert.ok(lessons, "the response includes the lessons section");
    assert.deepEqual(lessons.session, {
      count: 0, kinds: [], mostCommonKind: null, oldestAt: null, items: [],
      command: "/review", warning: "Could not read the session lessons folder. Check sessionLessons.folder in palantir.config.json.", error: null,
    });
    assert.deepEqual(lessons.agent, {
      count: 0, kinds: [], mostCommonKind: null, oldestAt: null, items: [],
      command: "/lesson-review", note: "Run this command in a chat in Palantír's own repo.", warning: null, error: null,
    });
  }
});
