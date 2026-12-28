import { itemTypeText } from "../../pi/proton-pass/item-types.ts";
import { protonPass } from "./plugin.ts";

export const messages = protonPass.messages({
  en: {
    ...itemTypeText("en").review,
    title: "Proton Pass",
    ask: "Use Proton Pass",
    review: "Review request",
    cancel: "Cancel",
    authorize: "Authorize",
    next: "Continue",
    save: "Save",
    signIn: "Sign in",
    optional: "optional",
    remember: "Remember in the desktop keyring",
    busy: "Working…",
    input: "Enter the requested text",
    choose: "Choose one",
    form: "Enter the requested fields",
  },
  nl: {
    ...itemTypeText("nl").review,
    title: "Proton Pass",
    ask: "Proton Pass gebruiken",
    review: "Verzoek beoordelen",
    cancel: "Annuleren",
    authorize: "Toestaan",
    next: "Doorgaan",
    save: "Opslaan",
    signIn: "Aanmelden",
    optional: "optioneel",
    remember: "Onthoud in de sleutelbos van dit systeem",
    busy: "Bezig…",
    input: "Voer de gevraagde tekst in",
    choose: "Kies er één",
    form: "Vul de gevraagde velden in",
  },
});
