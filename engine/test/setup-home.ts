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
