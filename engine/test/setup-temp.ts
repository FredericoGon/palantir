import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Gives the whole run one temp folder, which every test file inherits through `TMPDIR`, and removes it when the run
 * ends. A test that fails before its own cleanup, or a file whose tests are all skipped (Vitest runs no hooks for it),
 * then leaves nothing behind. The temp directory is often a small in-memory disk, and tests in every project fail when
 * it is full.
 *
 * The folder is given by its real path: on macOS the temp directory is behind a link, and tests compare paths with the
 * ones that a child process or the engine reports, which have links resolved.
 */
export default function setupTemp(): () => void {
  const systemTemp = process.env.TMPDIR;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "isengard-test-")));
  process.env.TMPDIR = root;
  return () => {
    if (systemTemp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = systemTemp;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
}
