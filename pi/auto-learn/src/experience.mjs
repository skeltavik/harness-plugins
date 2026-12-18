import { createHmac, randomBytes } from "node:crypto";
import { hash } from "./patch.mjs";

const retention = 90 * 86400000;
export const version = files => hash(JSON.stringify([...files].sort(([a],[b]) => a<b?-1:a>b?1:0)));

function digest(key, ...fields) {
  return createHmac("sha256",key).update(JSON.stringify(fields)).digest("hex");
}

// Only the fixed fields below may enter the experience ledger. Reads are
// exposure signals, never proof that a skill caused success or failure.
export function recordExperience(store, scope, {session,entry,question,label,skill,retrieved}, now=Date.now()) {
  if (!["success","failure","correction","irrelevant","workflow"].includes(label)
    || !session || !entry || !question) throw Error("Incomplete experience");
  return store.tx(()=>{
    const name="experiences:"+scope;
    const {key,rows}=store.get(name,null)??{key:randomBytes(32).toString("hex"),rows:[]};
    const id=digest(key,scope,"event",session,entry);
    if (rows.some(r=>r.id===id)) return false;
    const row={
      id, time:now, label, retrieved:retrieved===true,
      task:digest(key,scope,"question",question.normalize("NFC").trim()),
      skill:skill?digest(key,scope,"skill",skill.name,skill.version):null,
    };
    store.set(name,{key,rows:[...rows.filter(r=>r.time>now-retention),row].slice(-256)});
    return true;
  });
}

/** @param {{name:string,version:string|null}} [skill] */
export function experiences(store,scope,skill=undefined,now=Date.now()) {
  const {key,rows}=store.get("experiences:"+scope,null)??{rows:[]};
  const selected=skill&&key?digest(key,scope,"skill",skill.name,skill.version):null;
  const counts={success:0,failure:0,correction:0,workflow:0,irrelevant:0};
  const corrected=new Set();
  let total=0,retrieved=0,repeatedCorrections=0;
  for (const row of rows) {
    if (row.time<=now-retention || (skill && row.skill!==selected)) continue;
    total++;
    counts[row.label]++;
    if(row.retrieved) retrieved++;
    if(["correction","workflow","irrelevant"].includes(row.label)){
      if(corrected.has(row.task)) repeatedCorrections++;
      corrected.add(row.task);
    }
  }
  return {total,retrieved,...counts,repeatedCorrections,distinctCorrections:corrected.size};
}
