import { type Context, defineFacet, forbidden, invalid, obj, until } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import {
  admitBySessionAccess, type ConversationId, defineDoc, defineExtension, defineSignal, type TaskId,
} from "@earendil-works/pi-roam/v1/worker";
import {
  answered, defineTool, HarnessPlugins, type OpenHarness, SessionHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { result, validate } from "./answers.ts";
import { Questionnaire, Questions, Result, type State, type Submission } from "./contract.ts";
import { questions } from "./plugin.ts";

export const Prompt = defineDoc<State>({
  kind: questions.id("pending"), version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ pending: null }), checkpointWhen: () => true,
});
export const Reply = defineSignal({ name: questions.id("reply"), version: 1, schema: Result });
const key = "answer";

const ask = defineTool({
  name: "ask_user_question", direct: true, scope: "main", executionMode: "sequential", replay: "safe",
  description: "Ask the person when a decision matters and you cannot infer their preference. " +
    "Pauses this run until they submit or cancel. Group 1–4 questions, each with a short header, 2–4 distinct " +
    "choices with descriptions, optional Markdown preview, and optional multiSelect. Free text and notes are built in. " +
    "Don't ask for secrets. Replies are visible in the session. Cancellation is not consent.",
  parameters: obj({ questions: Questions }), structuredOutputSchema: Result,
  async execute({ questions }, api, ctx) {
    validate(questions);
    const reply = await api.readSignal(Reply, key, ctx);
    if (reply?.kind === "value") return answered(reply.value);
    await api.commit(async tx => {
      const state = await tx.doc(Prompt, api.conversationId);
      const old = state.pending;
      if (old && old.task !== api.taskId) {
        const previous = await tx.task(old.task as TaskId);
        if (previous && previous.state.status !== "terminal")
          throw invalid("args", "Another questionnaire is already open. Ask questions together.");
      }
      state.pending = { task: api.taskId, questions };
    }, ctx);
    return { kind: "sleep", signals: [Reply.key(key)] };
  },
  async cancel(_args, api, ctx) {
    await api.commit(async tx => {
      const state = await tx.doc(Prompt, api.conversationId);
      if (state.pending?.task === api.taskId) state.pending = null;
    }, ctx);
  },
});

export default defineFacet((host, self) => {
  self.contribute(HarnessPlugins, [defineExtension({ name: questions.id("tools"), tools: [ask] })]);
  host.serve(Questionnaire, ({ conversation }, principal, _access, part) => {
    const harness = part.registry(SessionHarness);
    const id = conversationId(conversation);
    part.retryOn(harness);
    return {
      current: () => part.follow(harness, async (open: OpenHarness, observer, ctx) => {
        const store = open.durable;
        if (!await store.conversation(id, ctx)) return { value: { pending: null }, detach() {} };
        const watch = await store.observeDoc(Prompt, id, observer, ctx);
        if (watch) return watch;
        await store.commit(async tx => { await tx.doc(Prompt, id); }, ctx);
        return (await store.observeDoc(Prompt, id, observer, ctx))!;
      }),
      async respond(input, ctx) {
        if (principal?.kind !== "person") throw forbidden("Only people can answer a questionnaire.");
        const open = await until(harness, value => !!value, ctx);
        if (!open || open.closing) throw invalid("args", "Session is not available.");
        await settle(open, id, input, ctx);
        return null;
      },
    };
  }, { admit: admitBySessionAccess(Questionnaire) });
});

export async function settle(open: OpenHarness, id: ConversationId, input: Submission, ctx: Context) {
  await open.ready(ctx);
  open.durable.resume();
  await open.durable.commit(async tx => {
    const state = await tx.doc(Prompt, id);
    const pending = state.pending;
    if (!pending || pending.task !== input.task) throw invalid("args", "Questionnaire already closed.");
    const value = result(pending.questions, input);
    // First valid answer wins. Take the task id only from this conversation.
    const outcome = await tx.signal(pending.task as TaskId, Reply, key, value);
    if (outcome === "invalid") throw invalid("args", "Invalid questionnaire response.");
    state.pending = null;
  }, ctx);
}
