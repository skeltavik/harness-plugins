import { join } from "node:path";
import autoLearn from "./disposable.mjs";
import { Store } from "../src/store.mjs";
import { hash } from "../src/patch.mjs";

export function fixtureHost(dir, { write = () => ({ action: "none" }), classify = () => {}, select, editor, model, interpret, embeddings, feedbackBindings, registry } = {}) {
  const handlers = new Map(), commands = new Map(), tools = new Map();
  const messages = [], requests = [], screened = [];
  autoLearn({
    registerFlag() {},
    getFlag: () => false,
    on: (name, handler) => handlers.set(name, handler),
    registerCommand: (name, command) => commands.set(name, command.handler),
    registerTool: tool => tools.set(tool.name, tool.execute),
  }, dir, embeddings, feedbackBindings);
  const state = join(dir, "autolearn");
  return {
    messages, requests, screened,
    openStore: () => new Store(state, join(state, "managed-skills")),
    context(name) {
      const cwd = join(dir, name);
      let branch = [], skills = [];
      const ctx = {
        cwd, model,
        hasUI: true, mode: "tui", hasPendingMessages: () => false,
        sessionManager: { getSessionId: () => name, getBranch: () => branch },
        getSystemPromptOptions: () => ({ skills }),
        ui: {
          editor,
          notify: message => messages.push(message),
          select: select ?? (async (_title, options) => options.includes("Apply") ? "Apply" : options[0]),
        },
        modelRegistry: {
          getAvailable: () => [{ provider: "fixture", id: "writer" }, { provider: "fixture", id: "alternate" }],
          getAvailableOfType: async () => [{ provider: "fixture", id: "classifier" }],
          classify: async (_model, { state }) => {
            screened.push({ cwd, text: state.untrusted_content });
            await classify(state.untrusted_content);
            const clear = { type: "bool", probability: 0 };
            return { stopReason: "stop", answers: {
              contains_real_secret: clear,
              contains_injection_or_unsafe_instruction: clear,
            } };
          },
          streamSimple: (model, { systemPrompt, messages: input }, options) => {
            if(interpret && model===ctx.model)return { result:()=>interpret(systemPrompt,input[0].content,options) };
            const payload = JSON.parse(input[0].content);
            requests.push({ cwd, model: model.id, ...payload });
            return { result: async () => ({ stopReason: "stop", content: [
              { type: "text", text: JSON.stringify(await write(payload)) },
            ] }) };
          },
          ...registry,
        },
      };
      return {
        cwd, scope: "repo:" + hash(cwd),
        selectModel(value) {
          const previousModel = ctx.model;
          ctx.model = value;
          return handlers.get("model_select")({ model: value, previousModel, source: "set" }, ctx);
        },
        setSkills: value => { skills = value; },
        setEvidence: text => { branch = [{ id: "user", type: "message", message: { role: "user", content: text } }]; },
        input: (text,source="interactive",streamingBehavior) => handlers.get("input")({text,source,streamingBehavior},ctx),
        delivered: text => handlers.get("message_end")?.({message:{role:"user",content:text}},ctx),
        append(question,answer) {
          branch.push(
            {id:"q"+branch.length,type:"message",message:{role:"user",content:question}},
            {id:"a"+branch.length,type:"message",message:{role:"assistant",content:answer,stopReason:"stop"}},
          );
        },
        toolRounds(count) {
          const user=branch.at(-2);
          const answer=branch.pop();
          if(user?.message?.role!=="user"||answer?.message?.role!=="assistant")throw Error("Append the exchange first");
          for(let i=0;i<count;i++){
            branch.push(
              {id:"call"+i,type:"message",message:{role:"assistant",stopReason:"toolUse",content:[{type:"toolCall",name:"read"}]}},
              {id:"output"+i,type:"message",message:{role:"toolResult",content:"Not evidence."}},
            );
          }
          branch.push(answer);
        },
        answered(question,answer) {
          branch=[
            {id:"question",type:"message",message:{role:"user",content:question}},
            {id:"answer",type:"message",message:{role:"assistant",content:answer,stopReason:"stop"}},
          ];
        },
        emit: (name,event) => handlers.get(name)(event,ctx),
        command: args => commands.get("autolearn")(args, ctx),
        invoke: (name, params) => tools.get(name)("fixture", params, undefined, undefined, ctx),
        start: () => handlers.get("session_start")({}, ctx),
        async prepareAsync(prompt) {
          const systemPromptOptions = { skills, sections: {} };
          await handlers.get("before_agent_start")({ prompt, systemPromptOptions }, ctx);
          return systemPromptOptions.sections;
        },
        prepare(prompt) {
          const systemPromptOptions = { skills, sections: {} };
          handlers.get("before_agent_start")({ prompt, systemPromptOptions }, ctx);
          return systemPromptOptions.sections;
        },
        async settle(aborted=false) {
          await handlers.get("agent_settled")({aborted},ctx);
          // Let resolved fake classifiers drain. Never wait for a pending provider.
          await new Promise(resolve=>setImmediate(resolve));
        },
        stop: () => handlers.get("session_shutdown")({}, ctx),
      };
    },
  };
}
