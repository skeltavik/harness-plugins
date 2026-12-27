import { facets, topicOf } from "./context.ts";
import { unmarked } from "./words.ts";

// Intent is a ranking signal, never proof of approval, authorization or provenance.
// Use the original statement, not aliases, graph neighbors or generated headings.
export type Kind = "correction" | "decision" | "preference" | "general";
const preference = /\b(?:i (?:prefer|want|expect|always|usually)|my preference|ik (?:wil|verwacht|verkies|gebruik altijd|heb liever|geef de voorkeur)|wil ik|heb ik liever|mijn voorkeur|voortaan|from now on)\b/iu;
const ui = /\b(?:ui|ux|interface[s]?|frontend|layout|design|themes?|thema['’]?s?|stijl(?:en)?|styles?|widgets?|dashboards?|screens?|scherm(?:en)?|component(?:s|en)?|visuali[sz](?:ation|atie)s?|visuali[sz]e(?:ren)?|vormgeving|ontwerp(?:en)?|(?:concept)?demo['’]?s?|prototyp(?:e|es|en)|mockups?)\b/iu;
const roam = /\b(?:pi[ -]?roam|auto[ -]?learn|elanor)\b/iu;
const convention = /\b(?:across|all|every(?:where)?|always|alle|altijd|overal|plugins?|extensions?|extensies?|demos?|widgets?)\b/iu;
const designSystem = /\b(?:elanor|design system|designsysteem|active theme|actieve thema|semantic tokens|design tokens)\b/iu;

export function priority(text: string, source?: string) {
  const clean = unmarked(text).normalize("NFKC");
  const kind: Kind = source === "correction" ? "correction" :
    topicOf(clean) ? "general" : facets(clean).includes("decision") ? "decision" :
    preference.test(clean) ? "preference" : "general";
  const conventionForUI = kind !== "general" && roam.test(clean) && convention.test(clean) && designSystem.test(clean);
  return { kind, conventionForUI };
}

export function designTask(query: string) {
  const line = unmarked(query).normalize("NFKC");
  return ui.test(line) && roam.test(line);
}

// Ambiguous one-word approvals and unrelated new tasks never inherit context.
// Only a short, explicit continuation can reuse a previously matched convention.
export function designFollowUp(query: string) {
  return query.length <= 160 && ui.test(query) &&
    /\b(?:die|deze|dit|dezelfde|daarvan|zoals besproken|those|these|that|this|same|as discussed)\b/iu.test(query) &&
    !/\b(?:instead|rather|another|other|andere?|liever|in plaats|unrelated)\b/iu.test(query);
}

export const bonus: Record<Kind, number> = { correction: 180, decision: 110, preference: 90, general: 0 };
