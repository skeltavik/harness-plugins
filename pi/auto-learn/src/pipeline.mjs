import { hash } from "./patch.mjs";
import { deterministic } from "./security.mjs";
export const correction = text => /(?:^|\n|\s)(?:no[,!. ]|nee[,!. ]|not like that|niet zo|gebruik altijd|use instead|actually[, ]|that failed|dat faalde|klopt niet|stop[,!. ])/i.test(text);
export function shouldCapture({toolCalls,corrected,min=5}){return corrected||toolCalls>=min;}
export function textOf(content){
  if(typeof content==="string")return content;
  if(!Array.isArray(content))return "";
  return content.filter(b=>b?.type==="text"&&typeof b.text==="string").map(b=>b.text).join("\n");
}
// No raw tool results, tool arguments, auth data, or session transcript in persistent candidate metadata.
export function transcript(entries){
  const messages=entries.filter(e=>e.type==="message").map(e=>e.message).filter(m=>m.role==="user"||m.role==="assistant");
  const selected=messages.slice(-8).map(m=>({role:m.role,text:textOf(m.content)}));
  if(!selected.some(m=>m.role==="user"&&m.text.trim()))return null;
  const content=JSON.stringify(selected);
  if(content.length>24000||selected.some(m=>deterministic(m.text).status!=="clean"))return null;
  return {content,query:selected.map(m=>m.text).join("\n"),digest:hash(content),corrected:messages.filter(m=>m.role==="user").slice(-1).some(m=>correction(textOf(m.content)))};
}
/**
 * @template {{name: string, text: string}} T
 * @param {string} query
 * @param {T[]} skills
 */
export function rankSkills(query,skills){
  const words=s=>new Set(s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)??[]);
  const q=words(query);
  return skills.map(s=>{const t=words(s.text),score=[...q].filter(x=>t.has(x)).length/Math.max(1,q.size);return {...s,score};}).filter(s=>s.score>0).sort((a,b)=>b.score-a.score).slice(0,3);
}
