import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ProactiveRecall } from "./proactive.ts";
import type { Store } from "./store.mjs";

// Look up the current turn on every notification, never retain a captured session.
export function recallHooks<T extends {scope:string;proactive?:ProactiveRecall}>(
  pi:ExtensionAPI, current:()=>T|undefined, canRecall:(ctx:ExtensionContext,t:T)=>boolean, store:()=>Store,
) {
  pi.on("tool_result",(event,ctx)=>{
    try{
      const turn=current();
      if(!turn?.proactive||event.parentToolCallId||!canRecall(ctx,turn))return;
      turn.proactive.observe(event,event.toolCallId,ctx.cwd,store(),turn.scope);
    }catch{/* Optional recall never changes tool execution. */}
  });
  pi.on("context",(event,ctx)=>{
    try{
      const turn=current(), recall=turn?.proactive;
      if(!turn||!recall||!canRecall(ctx,turn))return;
      const messages=event.messages.slice();
      let changed=false;
      for(let i=messages.length-1;i>=0;i--){
        const message=messages[i];
        if(message.role==="user")break;
        if(message.role!=="toolResult")continue;
        const text=recall.hint(message.toolCallId,store(),turn.scope);
        if(!text||message.content.some(c=>c.type==="text"&&c.text===text))continue;
        messages[i]={...message,content:[...message.content,{type:"text",text}]};
        changed=true;
      }
      if(changed)return {messages};
    }catch{/* Never persist reminders in the tool transcript. */}
  });
}
