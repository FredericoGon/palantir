import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tests never touch the developer's real ~/.isengard.
process.env.ISENGARD_HOME = mkdtempSync(join(tmpdir(), "isengard-home-"));
