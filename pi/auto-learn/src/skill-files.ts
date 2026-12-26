import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Skill } from "@earendil-works/pi-coding-agent";
import type { Store } from "./store.mjs";
import { hash } from "./patch.mjs";
type SkillIndex = readonly Pick<Skill,"name"|"filePath">[];
function skillPath(path:string){
  try{return realpathSync(path);}catch{return resolve(path);}
}
export function authoredCollision(root:string,name:string,index:SkillIndex){
  const managed=skillPath(join(root,name,"SKILL.md"));
  return index.some(skill=>skill.name===name&&skillPath(skill.filePath)!==managed);
}
export function assertUnshadowed(root:string,name:string,index:SkillIndex|undefined){
  if(!index)throw Error("Pi skill index unavailable");
  if(authoredCollision(root,name,index))throw Error("Authored skill collision");
}
export function snapshotSkill(name:string,originals:ReturnType<Store["originals"]>){
  const text=originals.get("SKILL.md");
  if(typeof text!=="string")return undefined;
  const entries=[...originals].sort(([a],[b])=>a<b?-1:a>b?1:0);
  const digest=hash(JSON.stringify(entries));
  if(digest===null)return undefined;
  return {name,text,digest,files:entries.flatMap(([file,contents])=>contents===null?[]:[[file,contents] as const])};
}
export function config(agentDir:string){
  const state=resolve(process.env.AUTOLEARN_HOME??join(agentDir,"autolearn"));
  const root=resolve(process.env.AUTOLEARN_SKILLS_DIR??join(state,"managed-skills"));
  return {state,root};
}
