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

// Nor the rest of the real home: with no sandbox, the commands Isengard runs when a sandbox is ready run on the host,
// and the one for Antigravity replaces the sign-in file in the home folder with a link. Inside an agent's sandbox,
// that cut off the agent's own sign-in.
process.env.HOME = mkdtempSync(join(tmpdir(), "isengard-user-home-"));
