# Ask User Question

The main agent can call `ask_user_question` directly or from Code Mode. The compact Elanor panel joins the top of the message field, below any Todos. A single question shows its title instead of tabs. No command or separate app is needed. The run waits for a response, including across reloads and worker restarts.

Each call takes 1–4 questions with a short header (16 characters), the question and 2–4 options with distinct labels (60 characters), descriptions and optional Markdown previews. Free text is built in; don't add “Other”, “Next” or “Type something.” as labels.

```js
return await tools.ask_user_question({
  questions: [{
    header: "Platforms",
    question: "Which platforms should we test?",
    multiSelect: true,
    options: [
      { label: "Desktop", description: "Keyboard and mouse", preview: "Test: Tab order" },
      { label: "Mobile", description: "Touch and small screens" }
    ]
  }]
})
```

Choose an option or write a multiline answer. With multiple selection you can do both. Add a note directly to a question. Send from the last question without a separate review step. You can skip questions and send just a note; `unanswered` lists skipped indexes. Use Back or select a question header to edit an earlier answer. Collapse keeps your drafts on this page; reloading discards unsent edits. Inside the panel, Ctrl/Command+Enter advances or submits on the last question. Cancel returns `{ cancelled: true, answers: [] }` without sending drafts; Stop aborts the run.

Only people with session send access can respond. The first submitted response wins. Answers are visible in the conversation; never use this for secrets or as an authorization mechanism. The result carries `cancelled`, `answers` (question index and text, kind, answer, optional selected labels, notes and single-choice preview).
