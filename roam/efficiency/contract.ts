import { oneOf } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { efficiency } from "./plugin.ts";

export const switches = ["fold", "scan"] as const;
export const Tools = efficiency.thing("tools", toolSwitches(switches, "Efficiency"));
export const Advice = efficiency.preference<"off" | "suggest">("advice", {
  version: 1, schema: oneOf("off", "suggest"), default: "off",
});

export const messages = efficiency.messages({
  en: {
    title: "Efficiency",
    note: "Keep original results in the transcript. Only the copies sent to the model change.",
    fold: "Reference repeated output and matching passages within one turn",
    scan: "Read independent files together in Code Mode",
    line: "Return numbered excerpts using the existing read permission. Ordinary reads stay available.",
    hidden: "No result folding or batch reads here.",
    group: "Composer",
    advice: "Suggest a lighter model setting",
    explain: "Check simple drafts locally. Show a suggestion only when there is a lighter option. Never send or switch automatically.",
    off: "Off", suggest: "Suggest",
    offer: (target: string) => "Consider " + target,
    question: (target: string) => "Switch to " + target + "?",
    model: "This short task may suit a model with lower listed prices from the same provider. Quality may differ.",
    level: "This short task may need less reasoning. The model stays the same.",
    scope: (from: string) => "Replaces " + from + " for this conversation and the session default until changed back. Check the picker before sending.",
    apply: "Change session setting",
  },
  nl: {
    title: "Efficiëntie",
    note: "De originele resultaten blijven in het gesprek. Alleen de kopieën voor het model veranderen.",
    fold: "Verwijs naar herhaalde uitvoer en identieke passages binnen één beurt",
    scan: "Lees onafhankelijke bestanden samen in Code Mode",
    line: "Toon genummerde fragmenten met de bestaande leesrechten. Gewoon lezen blijft mogelijk.",
    hidden: "Hier geen verkorte herhalingen of gebundelde leesacties.",
    group: "Berichtveld",
    advice: "Een lichtere modelinstelling voorstellen",
    explain: "Controleer eenvoudige conceptberichten lokaal. Toon alleen een voorstel als er een lichtere optie is. Nooit automatisch verzenden of wisselen.",
    off: "Uit", suggest: "Voorstellen",
    offer: (target: string) => "Overweeg " + target,
    question: (target: string) => "Wisselen naar " + target + "?",
    model: "Voor deze korte taak is er een model met lagere lijstprijzen bij dezelfde aanbieder. De kwaliteit kan verschillen.",
    level: "Voor deze korte taak volstaat mogelijk een lagere denkstand. Het model blijft hetzelfde.",
    scope: (from: string) => "Vervangt " + from + " voor dit gesprek én als sessiestandaard totdat je dit terugzet. Controleer de modelkiezer vóór je verzendt.",
    apply: "Sessie-instelling wijzigen",
  },
});
