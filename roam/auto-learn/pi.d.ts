// The two pure Pi modules shared by the Roam adapter. Keep these declarations
// local to this TS project: Pi itself infers all exports with allowJs.
declare module "*/pi/auto-learn/src/knowledge.mjs" {
  export function relation(left: string, right: string): "duplicate" | "conflict" | "unrelated";
}
declare module "*/pi/auto-learn/src/security.mjs" {
  export function deterministic(text: string): { status: "clean" } | { status: "blocked"; reason: string };
}
