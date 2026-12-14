import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { climb } from "./climb.mjs";
import { experiences, version } from "./experience.mjs";
import { hash, planFromFiles } from "./patch.mjs";
import { freezeSuite, move, snapshot } from "./replay.mjs";
import { provenance } from "./security.mjs";

const ledger=scope=>"replays:"+scope;
export function prepareExperiment(store,scope,name,suite) {
  const frozen=freezeSuite(suite);
  const base=snapshot(name,store.originals(name));
  const sources=store.proposals(scope).filter(p=>p.kind==="skill" && !p.payload.experiment &&
    p.payload.plan.name===name && p.payload.plan.action==="update");
  if(!sources.length||sources.length>6)throw Error("Need one to six pending updates");
  const moves=sources.map(p=>move(base,p.payload.plan));
  return {scope,base,sources,moves,frozen};
}

// Reserve both partitions and retire enrolled proposals in one transaction.
// Even interruption or a failed gate cannot turn a test set into search data.
function reserve(store,{scope,base,sources,frozen},id) {
  store.tx(()=>{
    const state=store.get(ledger(scope),{key:randomBytes(32).toString("hex"),used:{},runs:[]});
    if(state.runs.length>=128)throw Error("Project experiment limit reached");
    if(version(store.originals(base.name))!==base.version)throw Error("Stale champion");
    const mark=(kind,value,split)=>{
      const key=createHmac("sha256",state.key).update(JSON.stringify([scope,kind,value])).digest("hex");
      const prior=state.used[key];
      if(prior && prior!==id && (prior!=="search"||split==="holdout"))throw Error("Spent holdout");
      state.used[key]=split==="search"?"search":id;
    };
    for(const split of ["search","holdout"]){
      for(const row of frozen[split]){
        mark("task",row.key,split);
        mark("family",row.family,split);
      }
    }
    for(const source of sources){
      const changed=store.db.prepare("UPDATE proposals SET status='tested' WHERE id=? AND status='pending' AND kind='skill' AND payload=? AND NOT EXISTS (SELECT 1 FROM operations WHERE proposal_id=?)")
        .run(source.id,JSON.stringify(source.payload),source.id);
      if(!changed.changes||source.payload.scope!==scope)throw Error("Stale source");
    }
    state.runs.push(id);
    store.set(ledger(scope),state);
    store.set("run:"+id,{id,scope,name:base.name,sources:sources.map(p=>p.id),status:"reserved"});
  });
}

export function latestExperiment(store,scope) {
  const id=store.get(ledger(scope),{runs:[]}).runs.at(-1);
  if(!id)return null;
  const run=store.get("run:"+id,null);
  if(!run||run.scope!==scope)return null;
  if(!run.proposal)return run;
  const {status}=store.db.prepare("SELECT status FROM proposals WHERE id=?").get(run.proposal);
  const inverse=store.db.prepare(`SELECT status FROM proposals WHERE json_extract(payload,'$.rollback')=?
    AND status IN ('pending','applied') ORDER BY rowid DESC LIMIT 1`).get(run.proposal);
  return {...run,release:status,rollback:inverse?.status,
    champion:experiences(store,scope,{name:run.name,version:run.report.base}),
    finalist:experiences(store,scope,{name:run.name,version:run.report.finalist})};
}

export async function experiment(store,prepared,screen) {
  const {scope,base,moves,frozen}=prepared,id=randomUUID();
  reserve(store,prepared,id);
  const run=store.get("run:"+id,null);
  const {report,plan}=climb(base,moves,frozen);
  run.report=report;
  // Do not store a dictionary-testable digest of an operator's plain cases.
  report.suite=createHmac("sha256",store.get(ledger(scope),null).key).update(report.suite).digest("hex");
  run.status=plan?"awaiting-screen":report.verdict;
  store.set("run:"+id,run);
  if(!plan)return run;
  const clear=await screen(plan);
  return store.tx(()=>{
    if(!clear || version(store.originals(base.name))!==base.version){
      run.status="deferred";
    }else{
      run.planHash=hash(JSON.stringify(plan));
      run.status="review";
      run.proposal=store.stage("skill",{scope,plan,experiment:id,evidence:{...provenance([]),tainted:true}});
    }
    store.set("run:"+id,run);
    return run;
  });
}

// Recheck the complete champion, including unchanged references, under the
// operation lock as well as before displaying the promotion evidence.
export function validatePromotion(store,id,payload) {
  const {experiment,plan,scope,rollback}=payload;
  const run=store.get("run:"+experiment,null);
  if(!run||run.scope!==scope||run.name!==plan.name||run.status!=="review"||
    run.report.verdict!=="review"||run.proposal!==(rollback||id))throw Error("Invalid evidence");
  const current=version(store.originals(plan.name));
  if(rollback){
    const inverse=rollbackPlan(store,scope,plan.name);
    if(inverse.rollback!==rollback||JSON.stringify(inverse.plan)!==JSON.stringify(plan))throw Error("Stale rollback");
  }else if(current!==run.report.base||run.planHash!==hash(JSON.stringify(plan)))throw Error("Stale promotion");
  return {...run,experience:experiences(store,scope,{name:run.name,version:current})};
}

export function rollbackPlan(store,scope,name) {
  const last=store.db.prepare(`SELECT o.payload AS plan,p.payload AS proposal,p.id FROM operations o
    LEFT JOIN proposals p ON p.id=o.proposal_id
    WHERE o.phase='finalized' AND json_extract(o.payload,'$.name')=? ORDER BY o.rowid DESC LIMIT 1`).get(name);
  if(!last?.proposal)throw Error("No promotion");
  const {experiment,scope:owner,rollback}=JSON.parse(last.proposal);
  const run=store.get("run:"+experiment,null);
  if(owner!==scope||rollback||!experiment||run?.proposal!==last.id||
      version(store.originals(name))!==run.report.finalist)throw Error("No current project promotion");
  const prior=JSON.parse(last.plan);
  const plan=planFromFiles(name,"undo",prior.files.map(f=>({file:f.file,before:f.after,after:f.before})));
  return {scope,experiment,rollback:last.id,plan,evidence:provenance([])};
}
