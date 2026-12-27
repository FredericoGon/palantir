// Reading awkward run logs over GET /activity: unreadable, very long, retried, and holding text that looks like a run header.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { chmod, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const LIMIT = 2 * 1024 * 1024;
const attempt = (startedAt, body) => `\n--- Run started: ${startedAt} ---\nIteration 1/1\nAgent started\n${body}`;
const FINISHED = "Agent stopped\nRun complete: agent finished after 1 iteration(s).\n";

let tmp, logDir, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});
const get = async (path) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: res.status, json: await res.json() };
};
const activity = (file) => get(`/activity?project=alpha&file=${file}`);
const activityOf = async (file, text) => {
  await writeFile(join(logDir, file), text);
  const res = await activity(file);
  assert.equal(res.status, 200);
  return res.json;
};
const textsOf = (json, kind) => json.entries.filter((e) => e.kind === kind).map((e) => e.text);

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-activity-log-"));
  logDir = join(tmp, "projects", "alpha", ".sandcastle", "logs");
  await mkdir(logDir, { recursive: true });
  port = await spare();
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), PROJECTS_DIR: join(tmp, "projects"), PALANTIR_CONFIG: join(tmp, "none.json"), ISENGARD_HOME: join(tmp, "no-home") },
    stdio: ["ignore", "pipe", "ignore"],
  });
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (c) => reject(new Error(`server exited ${c}`)));
    child.stdout.on("data", (d) => { if (String(d).includes("Palantír:")) resolve(); });
  });
});

after(async () => {
  child?.removeAllListeners("exit");
  child?.kill();
  await rm(tmp, { recursive: true, force: true });
});

test("a log that cannot be read is an error for that log only, and Palantír keeps running", { skip: process.getuid?.() === 0 && "root can read every file" }, async () => {
  const locked = join(logDir, "locked.log");
  await writeFile(locked, attempt("2026-12-10T10:00:00.000Z", "Hello.\n"));
  await writeFile(join(logDir, "readable.log"), attempt("2026-12-10T10:00:00.000Z", "Hello.\n"));
  await chmod(locked, 0o000);
  try {
    const res = await activity("locked.log");
    assert.equal(res.status, 500);
    assert.match(res.json.error, /could not read locked\.log/);
    assert.equal((await activity("readable.log")).status, 200);

    const state = await get("/state");
    assert.equal(state.status, 200);
    const files = state.json.projects.find((p) => p.name === "alpha").runs.map((r) => r.file);
    assert.ok(files.includes("readable.log"), "the other runs still show");
    assert.ok(!files.includes("locked.log"));
  } finally {
    await rm(locked, { force: true });
  }
});

test("very long here-documents do not hold up the server", async () => {
  const body = "body line\n".repeat(20_000);
  const long = attempt("2026-12-10T10:00:00.000Z", `Bash(cat > big.txt <<'EOF'\n${body}EOF)\nWritten.\n${FINISHED}`);
  const many = attempt("2026-12-10T10:00:00.000Z", `${"Bash(cat > cut.txt <<'EOF'…)\n".repeat(20_000)}Written.\n${FINISHED}`);
  for (const [file, text] of [["long-heredoc.log", long], ["many-heredocs.log", many]]) {
    const start = performance.now();
    const json = await activityOf(file, text);
    const ms = performance.now() - start;
    assert.ok(ms < 2000, `${file} took ${Math.round(ms)} ms`);
    assert.deepEqual(textsOf(json, "message"), ["Written."]);
  }
});

test("a run header inside a command is part of the command, but a retry after a cut command is a new attempt", async () => {
  const sample = "--- Run started: 2020-01-01T00:00:00.000Z ---\nAgent started\nSample text.";
  const inside = await activityOf("header-inside.log", attempt(
    "2026-12-10T10:00:00.000Z",
    `Early message.\nBash(cat > sample.log <<'EOF'\n${sample}\nEOF)\nBash(git commit -m "Add a sample\n--- Run started: 2020-01-01T00:00:00.000Z ---\nas text")\nLate message.\n${FINISHED}`,
  ));
  assert.equal(inside.earlierAttempts, 0);
  assert.equal(inside.status, "done");
  assert.deepEqual(textsOf(inside, "message"), ["Early message.", "Late message."]);
  assert.ok(textsOf(inside, "tool")[0].includes(sample));

  // The first attempt's command was cut before its closing EOF, and the retry runs the same command in full.
  const retried = await activityOf("cut-then-retried.log",
    attempt("2026-12-10T10:00:00.000Z", "First try.\nBash(cat > a.txt <<'EOF'\none…)\n")
    + attempt("2026-12-10T11:00:00.000Z", `Second try.\nBash(cat > a.txt <<'EOF'\none\ntwo\nEOF)\nDone.\n${FINISHED}`));
  assert.equal(retried.earlierAttempts, 1);
  assert.deepEqual(textsOf(retried, "message"), ["Second try.", "Done."]);
});

test("a cut here-document does not swallow a retry that opens the same one inside a quoted shell command", async () => {
  const text = attempt("2026-12-10T10:00:00.000Z", "First try.\nBash(git commit -F - <<'EOF'\nCut mess…\n")
    + attempt("2026-12-10T11:00:00.000Z", `Second try.\nBash(/bin/bash -lc "cat > a.txt <<'\"'EOF'\none\nEOF\n"')\nDone.\n${FINISHED}`);
  const retried = await activityOf("cut-then-nested.log", text);
  assert.equal(retried.earlierAttempts, 1);
  const { json } = await get("/state");
  assert.equal(json.projects[0].runs.find((r) => r.file === "cut-then-nested.log").startedAt, "2026-12-10T11:00:00.000Z");
});

test("the 2 MB cut keeps the end of one huge last line, and a first line that is whole", async () => {
  for (const [file, ending] of [["huge-line.log", ""], ["huge-line-ended.log", "\n"]]) {
    const json = await activityOf(file, attempt("2026-12-10T10:00:00.000Z", `${"é".repeat(LIMIT)}THE END${ending}`));
    assert.match(json.entries[0].text, /omitted/);
    const [message] = textsOf(json, "message");
    assert.ok(message?.endsWith("THE END"), `${file} shows the newest message`);
    assert.ok(!message.includes("\uFFFD"), "no half character at the cut");
  }

  const tail = `First whole line.\n${"Bash(true)\n".repeat(1000)}`;
  const filler = "Bash(echo filler)\n".repeat(Math.ceil((LIMIT - tail.length) / 18));
  const kept = (tail + filler).slice(0, LIMIT - 1) + "\n";
  const edge = await activityOf("cut-on-a-line.log", attempt("2026-12-10T10:00:00.000Z", `Older line.\n${kept}`));
  assert.equal(textsOf(edge, "message")[0], "First whole line.");
  assert.ok(!textsOf(edge, "message").includes("Older line."));
});

test("a retry whose start is past the 2 MB cut does not show the previous attempt's retro", async () => {
  const log = attempt("2026-12-10T10:00:00.000Z", FINISHED)
    + attempt("2026-12-10T12:00:00.000Z", "Bash(echo padding)\n".repeat(Math.ceil((LIMIT * 1.1) / 19)));
  await writeFile(join(logDir, "long-retry-retro.log"), attempt("2026-12-10T11:00:00.000Z", `Old retro.\n${FINISHED}`));
  assert.equal((await activityOf("long-retry.log", log)).retro, null);

  // Its own retro, once written, does show.
  await writeFile(join(logDir, "long-retry-retro.log"), attempt("2026-12-10T13:00:00.000Z", `New retro.\n${FINISHED}`));
  const own = await activity("long-retry.log");
  assert.deepEqual(textsOf(own.json.retro, "message"), ["New retro."]);
});

test("attempts before the 2 MB cut are all counted", async () => {
  const early = ["08", "09", "10"].map((h) => attempt(`2026-12-10T${h}:00:00.000Z`, FINISHED)).join("");
  const padding = "Bash(echo padding)\n".repeat(Math.ceil((LIMIT * 1.1) / 19));

  // The latest attempt starts inside the last 2 MB.
  const inTail = await activityOf("many-attempts.log", `${early}${padding}${attempt("2026-12-10T11:00:00.000Z", `Latest.\n${FINISHED}`)}`);
  assert.equal(inTail.earlierAttempts, 3);
  assert.deepEqual(textsOf(inTail, "message"), ["Latest."]);

  // The latest attempt starts before the last 2 MB.
  const cut = await activityOf("many-attempts-cut.log", `${early}${attempt("2026-12-10T11:00:00.000Z", padding)}`);
  assert.equal(cut.earlierAttempts, 3);
  assert.match(cut.entries[0].text, /omitted/);
});
