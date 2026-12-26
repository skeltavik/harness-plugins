import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { transcript, textOf } from "./pipeline.mjs";

export function feedbackSnapshot(ctx:ExtensionContext,turn:{
  text:string; priorAnswer?:string; questionEntry?:string; question?:string;
}){
    const branch=ctx.sessionManager.getBranch();
    const user=branch.findLast(e=>e.type==="message"&&e.message.role==="user");
    if(user?.type!=="message"||user.message.role!=="user"||textOf(user.message.content).trim()!==turn.text)return;
    const before=branch.slice(0,branch.indexOf(user));
    const offer=before.findLast(e=>e.type==="message"&&e.message.role!=="system");
    const question=before.findLast(e=>e.type==="message"&&e.message.role==="user");
    if(offer?.type!=="message"||offer.message.role!=="assistant"||offer.message.stopReason!=="stop"||
      offer.id!==turn.priorAnswer||question?.type!=="message"||question.id!==turn.questionEntry||
      question.message.role!=="user"||textOf(question.message.content).trim()!==turn.question)return;
    const data=transcript([question,offer,user]);
    if(data)return {entry:branch.at(-1)?.id,data};
  }
