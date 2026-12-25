import { questions } from "./plugin.ts";

export const messages = questions.messages({
  en: {
    title: "Questions", ask: "Ask a question", wait: "Waiting for your answer",
    many: "Select multiple", custom: "Write your own answer",
    note: "Add note", noteHint: "Note for this question", global: "Note for the agent (optional)",
    preview: "Preview", skip: "Skip", next: "Next", review: "Review", submit: "Send answers", cancel: "Cancel",
    expand: "Expand questions", collapse: "Collapse questions", empty: "Not answered", back: "Back",
    shared: "Answers are visible in this conversation.",
  },
  nl: {
    title: "Vragen", ask: "Vraag stellen", wait: "Wacht op je antwoord",
    many: "Meerdere mogelijk", custom: "Schrijf je eigen antwoord",
    note: "Notitie", noteHint: "Notitie bij deze vraag", global: "Notitie voor de agent (optioneel)",
    preview: "Voorbeeld", skip: "Overslaan", next: "Volgende", review: "Overzicht", submit: "Versturen", cancel: "Annuleren",
    expand: "Vragen uitklappen", collapse: "Vragen inklappen", empty: "Niet beantwoord", back: "Terug",
    shared: "Antwoorden zijn zichtbaar in dit gesprek.",
  },
});
