// Extracted from @openuidev/lang-core 1.4.2 (MIT); see LICENSE and extract.mjs.
type ASTNode = {
  k: "Comp";
  name: string;
  args: ASTNode[];
  mappedProps?: Record<string, ASTNode>; /** Set on an `@Name(...)` call whose name is not a built-in or action step. */
  fn?: true; /** A component call's id: its statement's name, or `name.n` for the nth call inside it. */
  componentId?: string;
} | {
  k: "Str";
  v: string;
} | {
  k: "Num";
  v: number;
} | {
  k: "Bool";
  v: boolean;
} | {
  k: "Null";
} | {
  k: "Arr";
  els: ASTNode[];
} | {
  k: "Obj";
  entries: [string, ASTNode][];
} | {
  k: "Ref";
  n: string;
} | {
  k: "Ph";
  n: string;
} | {
  k: "StateRef";
  n: string;
} | {
  k: "RuntimeRef";
  n: string;
  refType: "query" | "mutation";
} | {
  k: "BinOp";
  op: string;
  left: ASTNode;
  right: ASTNode;
} | {
  k: "UnaryOp";
  op: string;
  operand: ASTNode;
} | {
  k: "Ternary";
  cond: ASTNode;
  then: ASTNode;
  else: ASTNode;
} | {
  k: "Member";
  obj: ASTNode;
  field: string;
} | {
  k: "Index";
  obj: ASTNode;
  index: ASTNode;
} | {
  k: "Assign";
  target: string;
  value: ASTNode;
};
declare function walkAST(node: ASTNode, visit: (node: ASTNode) => void): void;
declare const enum T {
  Newline = 0,
  LParen = 1,
  // (
  RParen = 2,
  // )
  LBrack = 3,
  // [
  RBrack = 4,
  // ]
  LBrace = 5,
  // {
  RBrace = 6,
  // }
  Comma = 7,
  // ,
  Colon = 8,
  // :
  Equals = 9,
  // =
  True = 10,
  False = 11,
  Null = 12,
  EOF = 13,
  Str = 14,
  // carries string value
  Num = 15,
  // carries numeric value
  Ident = 16,
  // lowercase identifier — becomes a reference
  Type = 17,
  // PascalCase identifier — becomes a component name or reference
  StateVar = 18,
  // $identifier — reactive state reference
  Dot = 19,
  // .
  Plus = 20,
  // +
  Minus = 21,
  // -
  Star = 22,
  // *
  Slash = 23,
  // /
  Percent = 24,
  // %
  EqEq = 25,
  // ==
  NotEq = 26,
  // !=
  Greater = 27,
  // >
  Less = 28,
  // <
  GreaterEq = 29,
  // >=
  LessEq = 30,
  // <=
  And = 31,
  // &&
  Or = 32,
  // ||
  Not = 33,
  // !
  Question = 34,
  // ?
  BuiltinCall = 35
}
type Token = {
  t: T;
  v?: string | number; /** Source offset. Set on the tokens that can open or close a statement: identifiers, newlines, EOF. */
  start?: number;
};
//#endregion
//#region src/parser/expressions.d.ts
/**
 * Parse a token array into an AST node using a Pratt (top-down operator
 * precedence) parser.
 */
declare function parseExpression(tokens: Token[]): ASTNode;
//#endregion
//#region src/parser/lexer.d.ts
/**
 * Tokenize an openui-lang source string into a flat token array.
 *
 * Handles all token types: identifiers, literals, operators,
 * state variables ($name), dot access, ternary.
 */
declare function tokenize(src: string): Token[];
export { type ASTNode, parseExpression, tokenize, walkAST };
