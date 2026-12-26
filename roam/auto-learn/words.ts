// Avoid linking every pair of notes that starts with “In this project we use …”.
const common = new Set(`
  about again all also always and any are ask been before but can could did does doing don't each for from get give
  had has have help here how into just like make more must need never not now only our out please prefer prefers equals
  preference preferences project projects remember should show some tell than that the their them then there these they
  this those use used uses using want was what when where which who why will with work would you your
  aan alle als altijd bij deze die dit doen door dus een eens geen gebruik gebruiken gebruikt geef graag had heb
  hebben heeft hem het hier hoe hun kan kiezen kies kunnen liever maar met meer mijn moet moeten naar niet nooit nog
  ons onze ook over uit van voor wat welke welk werk wij wil willen wordt zoals zijn zou
`.trim().split(/\s+/));
const acronyms = new Set(["ai", "cd", "ci", "c#", "db", "js", "ml", "ts", "ui", "ux"]);

export const unmarked = (text: string) => text.replace(/\[REDACTED:[a-z0-9_]{2,36}\]/g, " ");

// A redaction marker contributes neither topics, matches nor confidence.
export function terms(text: string): Set<string> {
  const words = unmarked(text).normalize("NFKC").toLowerCase().match(/c(?:\+\+|#)|[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter(word => acronyms.has(word) || (word.length >= 3 && /\p{L}/u.test(word) && !common.has(word))));
}
