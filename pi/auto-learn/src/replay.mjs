import { hash, makePlan, relativeFile, skillName } from "./patch.mjs";
import { version } from "./experience.mjs";
import { deterministic } from "./security.mjs";

// Copy only complete, managed text. No host paths, state, I/O handles or
// evaluation labels are available to the reader.
export function snapshot(name, originals) {
  skillName(name);
  if (!originals.has("SKILL.md") || originals.size > 16) throw Error("Unsupported skill");
  let bytes=0;
  const files=[];
  for (const [file,text] of originals) {
    relativeFile(file);
    if (typeof text!=="string" || deterministic(text).status!=="clean" ||
        (bytes+=Buffer.byteLength(text))>128000) throw Error("Unsafe or oversized snapshot");
    files.push(Object.freeze([file,text]));
  }
  return Object.freeze({name,files:Object.freeze(files),version:version(files),bytes});
}

// Reconstruct one anchored body edit from an existing staged update. Only
// existing, whole-line body blocks qualify. Never transplant frontmatter.
export function move(base,plan) {
  if(plan.name!==base.name || plan.action!=="update" || plan.files.length!==1)
    throw Error("Expected one managed update");
  const [{file,before,after}]=plan.files;
  const path=file.slice(base.name.length+1);
  if(file!==base.name+"/"+path || new Map(base.files).get(path)!==before ||
    typeof before!=="string" || typeof after!=="string") throw Error("Stale challenger");
  const a=before.split("\n"),b=after.split("\n");
  let start=0,end=0;
  while(start<a.length && a[start]===b[start]) start++;
  while(end<Math.min(a.length,b.length)-start && a.at(-1-end)===b.at(-1-end)) end++;
  if(start>=a.length-end) start--;
  if(start<0) throw Error("Missing anchor");
  const op={op:"replace_block",file:path,oldText:a.slice(start,a.length-end).join("\n"),
    newText:b.slice(start,b.length-end).join("\n")};
  const rebuilt=build(base,[op]);
  if(rebuilt.plan.files[0].after!==after) throw Error("Ambiguous challenger");
  return op;
}

export function build(base,ops) {
  const files=new Map(base.files);
  const plan=makePlan(base.name,{action:"update",ops},files);
  for(const f of plan.files) files.set(f.file.slice(base.name.length+1),f.after);
  const arm=snapshot(base.name,files);
  if(arm.bytes>base.bytes+4096) throw Error("Growth limit exceeded");
  return {arm,plan};
}

const normalize=s=>s.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu," ");
const words=s=>new Set(normalize(s).match(/[\p{L}\p{N}]+/gu));

// Offline extractive task. Retrieve the one paragraph containing all cue
// words. Ambiguity is a miss. Only the scorer receives the expected span.
export function readSkill(arm,input) {
  const cues=words(input);
  const hits=[];
  for(const [path,text] of arm.files) {
    const body=path==="SKILL.md"?text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,""):text;
    for(const paragraph of body.split(/\r?\n\s*\r?\n/)){
      const terms=words(paragraph);
      if([...cues].every(word=>terms.has(word))) hits.push(paragraph);
    }
  }
  return hits.length===1 ? hits[0] : hits.length ? undefined : null;
}

export function freezeSuite(suite) {
  const seen=new Set(),families=new Set();
  function split(rows,holdout) {
    if(!Array.isArray(rows)||rows.length<3||rows.length>32) throw Error("Need 3–32 tasks per split");
    const cases=rows.map(({family,input,expected})=>{
      if(![family,input,...(expected===null?[]:[expected])].every(value=>typeof value==="string" &&
        value.trim() && value.length<=256 && deterministic(value).status==="clean")) throw Error("Invalid task");
      const key=[...words(input)].sort().join(" ");
      if(!key||seen.has(key)||(holdout&&families.has(normalize(family))))throw Error("Overlapping tasks");
      seen.add(key);
      if(!holdout)families.add(normalize(family));
      return Object.freeze({family:normalize(family),input,expected,key});
    });
    if(!cases.some(t=>t.expected===null)||cases.filter(t=>t.expected!==null).length<2)
      throw Error("Need positive tasks and abstention controls");
    return Object.freeze(cases);
  }
  const search=split(suite.search,false),holdout=split(suite.holdout,true);
  return Object.freeze({search,holdout,digest:hash(JSON.stringify([search,holdout]))});
}

export function replay(arm,cases,reader=readSkill) {
  const passed=cases.map(({input,expected})=>{
    const output=reader(arm,input);
    return expected===null ? output===null :
      typeof output==="string" && output.includes(expected);
  });
  const falseHits=cases.filter((t,i)=>t.expected===null&&!passed[i]).length;
  return {passed,success:passed.filter(Boolean).length,total:cases.length,falseHits};
}
