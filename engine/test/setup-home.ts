import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tests never touch the developer's real ~/.isengard.
process.env.ISENGARD_HOME = mkdtempSync(join(tmpdir(), "isengard-home-"));

// Nor the real ~/.gitconfig: with no sandbox, Sandcastle runs `git config --global` on the host, which would replace
// the developer's identity with the test project's and add a safe.directory entry for every test repository.
const gitConfig = join(mkdtempSync(join(tmpdir(), "isengard-git-")), "config");
writeFileSync(gitConfig, "");
process.env.GIT_CONFIG_GLOBAL = gitConfig;

// Nor the rest of the real home: with no sandbox, the commands Isengard runs when a sandbox is ready run on the host.
// Isengard no longer links the Antigravity sign-in in a sandbox it did not build, but a link there would replace the
// home's own sign-in, and inside an agent's sandbox that cut off the agent's.
process.env.HOME = mkdtempSync(join(tmpdir(), "isengard-user-home-"));
