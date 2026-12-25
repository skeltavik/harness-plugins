import { invalid } from "@earendil-works/pi-roam/v1";
import type { Questions, Result, Submission } from "./contract.ts";

export function validate(questions: Questions) {
  const seen = new Set<string>();
  for (const q of questions) {
    const title = q.question.trim().toLowerCase();
    if (!title || !q.header.trim() || seen.has(title)) throw invalid("args", "Use distinct questions and non-empty headers.");
    seen.add(title);
    const labels = new Set<string>();
    for (const option of q.options) {
      const label = option.label.trim().toLowerCase();
      if (!label || !option.description.trim() || labels.has(label) || ["other", "type something.", "next"].includes(label))
        throw invalid("args", "Provide distinct, described choices. Free text is added automatically.");
      labels.add(label);
    }
  }
}

// Never trust labels, indexes or cardinality from the browser. The stored
// questionnaire is authoritative, and cancellation never leaks drafts.
export function result(questions: Questions, input: Submission): Result {
  if (input.cancelled) return { cancelled: true, answers: [] };
  if (questions.length !== input.responses.length) throw invalid("args", "Question count changed.");
  const unanswered: number[] = [];
  const answers = questions.map((q, questionIndex): Result["answers"][number] | null => {
    const { picks, custom, notes } = input.responses[questionIndex]!;
    const text = custom.trim();
    const count = picks.length + Number(!!text);
    if (!count && !notes.trim()) {
      unanswered.push(questionIndex);
      return null;
    }
    if ((!q.multiSelect && count > 1) || new Set(picks).size !== picks.length)
      throw invalid("args", "Invalid number of selections.");
    const selected = picks.map(index => {
      const option = q.options[index];
      if (!option) throw invalid("args", "Unknown choice.");
      return option;
    });
    const base = { questionIndex, question: q.question, ...(notes.trim() ? { notes: notes.trim() } : {}) };
    if (q.multiSelect) return { ...base, kind: "multi", selected: selected.map(o => o.label), answer: text || null };
    if (!selected.length) return { ...base, kind: "custom", answer: text || null };
    const choice = selected[0]!;
    return { ...base, kind: "option", answer: choice.label, ...(choice.preview ? { preview: choice.preview } : {}) };
  }).filter(answer => answer !== null);
  const globalNote = input.globalNote.trim();
  if (!answers.length && !globalNote) throw invalid("args", "Provide an answer or note.");
  return {
    cancelled: false, answers, ...(globalNote ? { globalNote } : {}),
    ...(unanswered.length ? { unanswered } : {}),
  };
}
