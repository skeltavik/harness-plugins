// Rebuild the dependency-free expression parser from an unpacked, pinned npm release.
// npm pack --ignore-scripts @openuidev/lang-core@1.4.2; tar -xzf openuidev-lang-core-1.4.2.tgz
// node extract.mjs ./package
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const read = file => readFileSync(join(process.argv[2], file), "utf8");
const {name,version} = JSON.parse(read("package.json"));
if (name !== "@openuidev/lang-core" || version !== "1.4.2") throw new Error("Unexpected parser release");
const write = (file, content) => writeFileSync(new URL(file, import.meta.url), content);
const header = "// Extracted from @openuidev/lang-core 1.4.2 (MIT); see LICENSE and extract.mjs.\n";
const between = (text, start, end) => {
  const from = text.indexOf(start), to = text.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error("Missing parser section: " + start);
  return text.slice(from, to).trimEnd() + "\n";
};
const js = read("dist/validation-CDnBBPkK.mjs");
const ast = read("dist/validation-Dwp7Xdnr.d.mts");
const types = read("dist/index.d.mts");
// Keep only the reserved names, not the implementation, schemas, actions or telemetry.
const names = ["Count","First","Last","Sum","Avg","Min","Max","Sort","Filter","Round","Abs","Floor","Ceil","Each","Run","ToAssistant","OpenUrl","Set","Reset","Action"];
write("LICENSE",read("LICENSE"));
write("openui.mjs",header +
  "const BUILTIN_CALLS = new Set(" + JSON.stringify(names) + ");\n" +
  between(js,"function isBuiltin(name)", "/** True for a step call") +
  between(js,"function walkAST(", "function toLiteralAST(") +
  between(js,"//#region src/parser/expressions.ts", "//#region src/parser/statements.ts") +
  "export { parseExpression, tokenize, walkAST };\n");
write("openui.d.mts", header +
  between(ast,"type ASTNode =", "//#endregion") +
  between(types,"declare const enum T {", "declare function tokenize(src: string): Token[];") +
  "declare function tokenize(src: string): Token[];\nexport { type ASTNode, parseExpression, tokenize, walkAST };\n");
