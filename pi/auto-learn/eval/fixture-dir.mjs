import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function fixtureDir(prefix) {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}
