import { questions } from "./plugin.ts";

export const messages = questions.messages({
  en: {
    title: "Questions", ask: "Ask a question", wait: (count: string, total: string) => `Questions (${count}/${total})`,
    many: "Select multiple", custom: "Write your own answer",
    note: "Add note", noteHint: "Note for this question", editNote: "Edit note",
    preview: "Preview", skip: "Skip", next: "Next", submit: "Send", cancel: "Cancel",
    expand: "Expand questions", collapse: "Collapse questions", back: "Back",
    shared: "Answers are visible in this conversation.",
  },
  nl: {
    title: "Vragen", ask: "Vraag stellen", wait: (count: string, total: string) => `Vragen (${count}/${total})`,
    many: "Meerdere mogelijk", custom: "Schrijf je eigen antwoord",
    note: "Notitie", noteHint: "Notitie bij deze vraag", editNote: "Notitie bewerken",
    preview: "Voorbeeld", skip: "Overslaan", next: "Volgende", submit: "Versturen", cancel: "Annuleren",
    expand: "Vragen uitklappen", collapse: "Vragen inklappen", back: "Terug",
    shared: "Antwoorden zijn zichtbaar in dit gesprek.",
  },
});
