import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));

let tmp, projects, home, port, srv;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});

async function loadPageHelpers() {
  const html = await readFile(INDEX, "utf8");
  const escSrc = html.match(/const esc = [^\n]+\n/)[0];
  const helpersStart = html.indexOf("const fmtNum =");
  const helpersEnd = html.indexOf("const ticketCard =");
  assert.ok(helpersStart > 0 && helpersEnd > helpersStart);
  const ticketCardSrc = html.match(/const ticketCard = [\s\S]*?\n};\n/)[0];
  const demoSrc = html.match(/function demoTickets\(feat\) \{[\s\S]*?\n}\n/)[0];
  const fn = new Function(
    "addEventListener",
    "ago",
    "openFileBtn",
    "ticketActionsHtml",
    "pullHtml",
    `${escSrc}\n${html.slice(helpersStart, helpersEnd)}\n${ticketCardSrc}\n${demoSrc}\nreturn { KIND_WORDS, retroHtml, ticketCard, demoTickets };`,
  );
  return { html, ...fn(() => {}, () => "just now", () => "", () => "", () => "") };
}

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-glossary-sugg-"));
  projects = join(tmp, "projects");
  home = join(tmp, "home");
  await mkdir(join(projects, "alpha", ".isengard"), { recursive: true });
  await mkdir(join(home, "lessons", "inbox"), { recursive: true });
  await writeFile(
    join(home, "lessons", "inbox", "2026-12-23-implementer-parcel-missing-term.md"),
    [
      "---",
      "kind: glossary-suggestion",
      'role: "implementer"',
      'project: "alpha"',
      'ticket: "feat/01"',
      'session: "s1"',
      'started: "2026-12-23T10:00:00.000Z"',
      "---",
      "",
      "# parcel: missing term",
      "",
      "Define parcel in the shared glossary.",
      "",
    ].join("\n"),
  );
  const runRec = {
    schemaVersion: 10,
    kind: "run",
    session: "s1",
    project: "alpha",
    ticket: "feat/01",
    ticketPath: ".scratch/feat/issues/01-a.md",
    role: "implementer",
    roleHash: "abc123def456",
    provider: "claude-code",
    model: "opus",
    startedAt: "2026-12-23T10:00:00.000Z",
    endedAt: "2026-12-23T10:05:00.000Z",
    outcome: "committed",
    start: "new",
    tokens: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 },
    branch: "sandcastle/feat/01-a",
    commits: ["deadbeef"],
    retro: {
      outcome: "done",
      tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
      commits: [],
      findings: [{ kind: "glossary-suggestion", summary: "parcel: missing term" }],
    },
  };
  await writeFile(join(projects, "alpha", ".isengard", "runs.jsonl"), `${JSON.stringify(runRec)}\n`);
  port = await spare();
  srv = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: String(port),
      PROJECTS_DIR: projects,
      ISENGARD_HOME: home,
      PALANTIR_CONFIG: join(tmp, "none.json"),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.stdout.on("data", (d) => { if (String(d).includes("Palantír:")) resolve(); });
  });
});

after(async () => {
  srv?.kill();
  await rm(tmp, { recursive: true, force: true });
});

test("Palantír names glossary-suggestion, styles its chip with its own colour, and shows it in demo data", async () => {
  const { html, KIND_WORDS, retroHtml, ticketCard, demoTickets } = await loadPageHelpers();
  assert.equal(KIND_WORDS["glossary-suggestion"], "glossary suggestion");
  assert.match(html, /\.ticket \.findings \.kind-glossary-suggestion\s*\{\s*background:/);

  const rendered = retroHtml({
    outcome: "done",
    tokens: { total: 10 },
    findings: [{ kind: "glossary-suggestion", summary: "parcel: missing term" }],
  });
  assert.match(
    rendered,
    /<span class="chip kind-glossary-suggestion">glossary suggestion<\/span> parcel: missing term/,
  );

  const tickets = demoTickets("shire");
  const demoWithSuggestion = tickets.find((t) =>
    t.runs.some((r) => r.retro?.findings?.some((f) => f.kind === "glossary-suggestion")),
  );
  assert.ok(demoWithSuggestion, "demoTickets should include a glossary-suggestion finding");
  const card = ticketCard({ name: "demo", tickets }, demoWithSuggestion);
  assert.match(card, /<span class="chip kind-glossary-suggestion">glossary suggestion<\/span>/);
});

test("/state forwards glossary-suggestion findings and counts inbox suggestions", async () => {
  const s = await (await fetch(`http://127.0.0.1:${port}/state`)).json();
  assert.equal(s.lessonInbox.count, 1);
  const alpha = s.projects.find((p) => p.name === "alpha");
  assert.deepEqual(alpha.setupIssues, []);
  assert.deepEqual(alpha.tickets[0].runs[0].retro.findings, [
    { kind: "glossary-suggestion", summary: "parcel: missing term" },
  ]);
});
