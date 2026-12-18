import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const hash = value => value === null ? null : createHash("sha256").update(value).digest("hex");
export function skillName(s) {
  if (typeof s !== "string" || s.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) throw Error("Invalid skill name");
  return s;
}
export function relativeFile(s) {
  if (s !== "SKILL.md" && !(typeof s === "string" && s.length <= 100 && /^references\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(s))) throw Error("Invalid managed file");
  return s;
}
function description(s) {
  if (typeof s !== "string" || !s.trim() || s.length > 1024 || /[\p{Cc}\p{Cf}<>]/u.test(s)) throw Error("Invalid description");
  return s.trim();
}
const STUB = /\b(?:preserve (?:the )?(?:pre-existing |existing )?(?:body )?verbatim|pre-existing body|rest unchanged|existing sections remain|keep existing (?:content|sections|body)|omitted for brevity)\b/i;
export function validateText(s) {
  if (typeof s !== "string" || !s.trim() || Buffer.byteLength(s) > 64_000 || /\x00/.test(s) || STUB.test(s)) throw Error("Invalid, oversized or placeholder content");
  return s;
}
function frontmatter(raw, name) {
  const m = /^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(raw);
  if (!m || !new RegExp("^name: " + name + "$", "m").test(m[2].replace(/\r/g,"")) || (m[2].match(/^description:/gm)||[]).length !== 1) throw Error("Unsupported frontmatter; manual migration required");
  return m[0];
}
function replace(raw, old, next) {
  if (typeof old !== "string" || !old || typeof next !== "string") throw Error("Invalid patch anchor");
  const i = raw.indexOf(old);
  if (i < 0 || raw.indexOf(old, i + 1) >= 0) throw Error("Patch anchor must match exactly once");
  return raw.slice(0,i) + next + raw.slice(i+old.length);
}
function diff(file, before, after) {
  const dir = mkdtempSync(join(tmpdir(),"autolearn-diff-"));
  try {
    const a=join(dir,"before"), b=join(dir,"after");
    writeFileSync(a,before??"",{mode:0o600}); writeFileSync(b,after??"",{mode:0o600});
    const r=spawnSync("git",["diff","--no-index","--no-ext-diff","--no-textconv","--no-color","--",a,b],{encoding:"utf8",maxBuffer:2_000_000,env:{PATH:process.env.PATH,HOME:dir,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null"}});
    if (r.status!==0&&r.status!==1) throw Error("Diff generation failed");
    return "--- "+(before===null?"/dev/null":"a/"+file)+"\n+++ "+(after===null?"/dev/null":"b/"+file)+"\n"+r.stdout.split("\n").slice(4).join("\n");
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
export function planFromFiles(name,action,files) {
  const rows=files.filter(f=>f.before!==f.after).map(f=>({...f,baseHash:hash(f.before),afterHash:hash(f.after)}));
  if(!rows.length) throw Error("Empty patch");
  return {name,action,files:rows,diff:rows.map(f=>diff(f.file,f.before,f.after)).join("\n"),byteDelta:rows.reduce((n,f)=>n+Buffer.byteLength(f.after??"")-Buffer.byteLength(f.before??""),0)};
}
export function makePlan(name,proposal,originals) {
  skillName(name);
  const next=new Map(originals), changed=new Set();
  const get=file=>{relativeFile(file);const raw=next.get(file);if(typeof raw!=="string")throw Error("Missing target file");return raw;};
  const put=(file,raw)=>{relativeFile(file);validateText(raw);next.set(file,raw);changed.add(file);};
  if(proposal.action==="create"){
    if(originals.size)throw Error("Skill already exists");
    if(typeof proposal.body!=="string"||!proposal.body.trim()||/^---(?:\r?\n|$)/.test(proposal.body))throw Error("Invalid body");
    put("SKILL.md","---\nname: "+name+"\ndescription: "+JSON.stringify(description(proposal.description))+"\nmetadata:\n  managed_by: auto-learn\n---\n\n"+proposal.body.trim()+"\n");
  }else if(proposal.action==="delete"){
    if(originals.size!==1||!originals.has("SKILL.md"))throw Error("Refusing delete with references or other assets");
    next.delete("SKILL.md");changed.add("SKILL.md");
  }else if(proposal.action==="update"){
    if(!Array.isArray(proposal.ops)||!proposal.ops.length||proposal.ops.length>16)throw Error("Structured ops required; full-file update disabled");
    const header=frontmatter(get("SKILL.md"),name);
    let moved=0;
    for(const op of proposal.ops){
      if(!op||typeof op!=="object")throw Error("Invalid operation");
      if(op.op==="update_description"){
        const raw=get("SKILL.md"), h=frontmatter(raw,name);
        put("SKILL.md",h.replace(/^description:[^\r\n]*$/m,()=>"description: "+JSON.stringify(description(op.description)))+raw.slice(h.length));
      }else if(op.op==="replace_block"){
        const file=relativeFile(op.file),raw=get(file),h=file==="SKILL.md"?frontmatter(raw,name):"";
        put(file,h+replace(raw.slice(h.length),op.oldText,op.newText));
      }else if(op.op==="append_section"){
        const file=relativeFile(op.file),raw=get(file);
        if(typeof op.heading!=="string"||!op.heading.trim()||/[\r\n#]/.test(op.heading)||typeof op.content!=="string"||!op.content.trim())throw Error("Invalid section");
        if(raw.split(/\r?\n/).includes("## "+op.heading))throw Error("Duplicate heading");
        put(file,raw+(raw.endsWith("\n")?"":"\n")+"\n## "+op.heading+"\n\n"+op.content.trim()+"\n");
      }else if(op.op==="create_reference"){
        const file=relativeFile(op.file);if(file==="SKILL.md"||next.has(file))throw Error("Reference exists or invalid");
        put(file,op.content);
        put("SKILL.md",get("SKILL.md")+"\n- See ["+file.slice(11,-3)+"]("+file+").\n");
      }else if(op.op==="split_section"){
        const file=relativeFile(op.file);if(file==="SKILL.md"||next.has(file))throw Error("Reference exists or invalid");
        const raw=get("SKILL.md"),h=frontmatter(raw,name),body=raw.slice(h.length),section=op.oldText;
        if(typeof section!=="string"||!/^## [^\n]+\n/.test(section))throw Error("Split requires a full section");
        const start=body.indexOf(section),end=start+section.length;
        if(start<0||(start>0&&body[start-1]!=="\n")||(end<body.length&&!/^\n*## /.test(body.slice(end))))throw Error("Incomplete section");
        put("SKILL.md",h+replace(body,section,"See ["+file.slice(11,-3)+"]("+file+").\n"));
        put(file,section);moved+=Buffer.byteLength(section);
      }else throw Error("Unknown patch operation");
    }
    const withoutDescription=s=>s.replace(/^description:[^\r\n]*$/m,"");
    if(withoutDescription(header)!==withoutDescription(frontmatter(get("SKILL.md"),name)))throw Error("Unexpected metadata modification");
    for(const file of changed){
      const before=originals.get(file),after=next.get(file);
      if(before&&after&&Buffer.byteLength(after)+(file==="SKILL.md"?moved:0)<Buffer.byteLength(before)*.75)throw Error("Shrink guard");
    }
  }else throw Error("Unknown action");
  return planFromFiles(name,proposal.action,[...changed].map(file=>({file:name+"/"+file,before:originals.get(file)??null,after:next.get(file)??null})));
}
