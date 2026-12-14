import { relation } from "./knowledge.mjs";
import { constants, openSync, closeSync, fstatSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { hash, makePlan, skillName } from "./patch.mjs";
import { deterministic, provenance } from "./security.mjs";
import { validExpiry } from "./store.mjs";

const limit = 512_000;

// Only an operator-supplied export is read. No paths, tool calls, grants,
// verification labels or executable undo instructions are taken from JSON.
export function readV2(file) {
  if(!isAbsolute(file)||resolve(file)!==realpathSync(file)||!file.endsWith(".json"))throw Error("Expected physical JSON path");
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.nlink!==1||stat.size>limit)throw Error("Invalid legacy export");
    const bytes=Buffer.alloc(stat.size+1);
    let read=0;
    while(read<bytes.length){
      const size=readSync(fd,bytes,read,bytes.length-read,null);
      if(!size)break;
      read+=size;
    }
    if(read!==stat.size)throw Error("Export changed");
    const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,read));
    const data=JSON.parse(text);
    if(!data||typeof data!=="object"||data.version!==2)throw Error("Expected version 2");
    const rows=[];
    for(const group of ["facts","proposals","skills","undo"]){
      if(!Object.hasOwn(data,group))continue;
      if(!Array.isArray(data[group])||rows.length+data[group].length>128)throw Error("Invalid export group");
      for(const row of data[group])rows.push({group,row});
    }
    if(!rows.length)throw Error("Empty legacy export");
    return {digest:hash(text),scope:data.scope,rows};
  }finally{closeSync(fd);}
}

function candidate(store,scope,group,row) {
  if(group==="facts"&&typeof row==="string")row={content:row};
  if(!row||typeof row!=="object"||Array.isArray(row))throw Error("Invalid row");
  if(row.scope!==undefined&&row.scope!==scope)return {status:"foreign"};
  if(group==="proposals"&&row.status!==undefined&&row.status!=="pending")return {status:"inactive"};
  const item=group==="undo"?row.before:group==="proposals"?row.proposal??row:row;
  if(!item||typeof item!=="object"||Array.isArray(item))throw Error("Invalid snapshot");
  if(item.scope!==undefined&&item.scope!==scope)return {status:"foreign"};
  const kind=item.action??item.kind??item.type??(group==="facts"?"fact":"create");
  if((group==="facts"&&kind!=="fact")||
     (["skills","undo"].includes(group)&&!["create","skill"].includes(kind))||
     (group==="proposals"&&!item.action&&!item.kind&&!item.type))return {status:"unsupported"};
  const evidence={...provenance([]),origin:"v2",tainted:true};
  let payload,preview;
  if(kind==="fact"){
    const content=item.content;
    const expires_at=item.expires_at??item.expiresAt??null;
    if(typeof content!=="string"||!content.trim()||content.length>600||content.split("\n").length>3||
      !validExpiry(expires_at))throw Error("Invalid legacy fact");
    payload={scope,content,expires_at,evidence};
    preview=content+(expires_at?"\nExpires "+new Date(expires_at).toISOString():"");
  }else if(kind==="create"||group==="skills"||group==="undo"){
    const name=skillName(item.name);
    if(store.originals(name).size||store.proposals(scope).some(p=>p.payload.plan?.name===name))return {status:"occupied"};
    const plan=makePlan(name,{action:"create",description:item.description,body:item.body},new Map());
    payload={scope,plan,evidence};
    preview=plan.diff;
  }else return {status:"unsupported"};
  if(/[\p{Cf}\p{Zl}\p{Zp}\x00-\x09\x0b-\x1f\x7f-\x9f]/u.test(preview)||
    deterministic(preview).status!=="clean"||deterministic(JSON.stringify(payload)).status!=="clean")throw Error("Unsafe legacy content");
  const key="migration:"+scope+":"+hash(JSON.stringify(payload));
  if(store.get(key,false))return {status:"imported"};
  if(payload.content){
    const issue=store.factIssue(scope,payload.content,true);
    if(issue)return {status:issue};
  }
  return {status:"ready",key,payload,preview,kind:payload.plan?"skill":"fact"};
}

export function inspectV2(store,scope,source) {
  if(source.scope!==undefined&&source.scope!==scope)throw Error("Different source project");
  const seen=new Set();
  const rows=source.rows.map(({group,row},index)=>{
    const label=group+" #"+(index+1);
    try{
      const result=candidate(store,scope,group,row);
      if(result.key&&seen.has(result.key))return {label,status:"duplicate"};
      if(result.key)seen.add(result.key);
      return {label,...result};
    }catch{return {label,status:"invalid or blocked"};}
  });
  // Treat conflicting rows symmetrically. File order is not authority.
  const ready=rows.filter(r=>r.status==="ready");
  for(const [i,left] of ready.entries()){
    for(const right of ready.slice(i+1)){
      const a=left.payload,b=right.payload;
      if(a.content&&b.content){
        const match=relation(a.content,b.content);
        if(match==="duplicate"&&right.status==="ready")right.status="duplicate";
        if(match==="conflict")left.status=right.status="conflict";
      }else if(a.plan&&a.plan.name===b.plan?.name)left.status=right.status="conflict";
    }
  }
  const digest=source.digest;
  return rows.map((row,index)=>{
    if(row.status!=="ready")return {...row,stage:undefined};
    const key=row.key;
    // Keep the cross-row decision bound to the exact reviewed export.
    // Rebuilding every skill diff for every approved row would be quadratic.
    return {...row,stage:file=>stageV2(store,scope,file,digest,index,key)};
  });
}

// Re-read and reconstruct under the write lock. Only the exact preview the
// operator selected may be staged, even if another session wrote meanwhile.
function stageV2(store,scope,file,digest,index,key) {
  return store.tx(()=>{
    const source=readV2(file);
    if(source.digest!==digest)throw Error("Changed export");
    const input=source.rows[index];
    const row=candidate(store,scope,input.group,input.row);
    if(row.status!=="ready"||row.key!==key)throw Error("Stale migration");
    const id=store.stage(row.kind,row.payload);
    store.set(key,id);
    return id;
  });
}
