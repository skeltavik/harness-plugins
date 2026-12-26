import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("shared runtime imports are staged and trigger the Roam workflow", () => {
  const root=fileURLToPath(new URL("../../",import.meta.url));
  const read=(name:string)=>readFileSync(join(root,name),"utf8");
  const fixture=read("roam/test/catalog.ts"), ci=read(".github/workflows/roam-plugins.yml");
  const paths=JSON.parse(read("package.json")).chord.plugins as string[];
  for (const dir of [...paths,"roam/shared"]) for (const file of readdirSync(join(root,dir))) {
    if (!/\.tsx?$/.test(file)) continue;
    const source=read(dir+"/"+file);
    assert.doesNotMatch(source,/@earendil-works\/pi-(coding-agent|tui)/);
    for(const [,path] of source.matchAll(/from ["']\.\.\/\.\.\/(pi\/[^"']+)["']/g)) {
      assert(fixture.includes('"'+path+'"'),"missing runtime fixture: "+path);
      for(const line of ci.split("\n").filter(l=>l.trim().startsWith("paths:")))
        assert(line.includes("'"+path+"'") || [...line.matchAll(/'(pi\/[^']+)\*\*'/g)].some(([,prefix])=>path.startsWith(prefix)),path);
    }
  }
});
