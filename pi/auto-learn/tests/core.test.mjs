import { fixtureDir } from "../eval/fixture-dir.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { realpathSync, mkdtempSync,rmSync,writeFileSync,mkdirSync,symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.mjs";
import { makePlan,hash } from "../src/patch.mjs";
import { deterministic,gate,decision } from "../src/security.mjs";
import { shouldCapture,transcript,rankSkills } from "../src/pipeline.mjs";
const name="fixture-skill";
const initial="---\nname: fixture-skill\ndescription: Example\n---\n\n## Setup\n\nKeep these steps.\n\n## Notes\n\n"+("Important unrelated line.\n".repeat(480));
const create={action:"create",description:"A reusable fixture",body:"## Setup\n\nRun the local fixture."};
test("exact update preserves every unrelated byte in a large skill",()=>{
  const plan=makePlan(name,{action:"update",ops:[{op:"replace_block",file:"SKILL.md",oldText:"Keep these steps.",newText:"Keep all these steps."}]},new Map([["SKILL.md",initial]]));
  assert.equal(plan.files[0].after,initial.replace("Keep these steps.","Keep all these steps."));
  assert.match(plan.diff,/\+Keep all these steps/);
});
test("rejects full rewrites, repeated anchors, stubs, traversal and shrink",()=>{
  const original=new Map([["SKILL.md",initial]]);
  for(const p of [{action:"update",body:"short"},{action:"update",ops:[{op:"replace_block",file:"SKILL.md",oldText:"Important unrelated line.",newText:""}]},{action:"update",ops:[{op:"append_section",file:"SKILL.md",heading:"Stub",content:"rest unchanged"}]},{action:"update",ops:[{op:"create_reference",file:"../outside.md",content:"x"}]},{action:"update",ops:[{op:"replace_block",file:"SKILL.md",oldText:"Important unrelated line.\n".repeat(480),newText:"short"}]}])assert.throws(()=>makePlan(name,p,original));
});
test("split moves a complete section byte-for-byte",()=>{
  const section="## Notes\n\n"+("Important unrelated line.\n".repeat(480));
  const plan=makePlan(name,{action:"update",ops:[{op:"split_section",file:"references/notes.md",oldText:section}]},new Map([["SKILL.md",initial]]));
  assert.equal(plan.files.find(f=>f.file.endsWith("/notes.md")).after,section);
  assert.match(plan.files.find(f=>f.file.endsWith("/SKILL.md")).after,/references\/notes.md/);
});
test("security gates block synthetic credentials and fail closed during outage",async()=>{
  assert.equal(deterministic("password: "+ "A1b2C3d4E5f6G7").status,"blocked");
  assert.equal(deterministic("ordinary fixture instructions").status,"clean");
  assert.equal(decision(await gate("benign",undefined),true),"defer");
  assert.equal(decision(await gate("benign",async()=>({secret:0,unsafe:.8})),true),"reject");
  assert.equal(decision(await gate("benign",async()=>({secret:0,unsafe:0}))),"propose");
});
test("short correction triggers capture",()=>{assert.equal(shouldCapture({toolCalls:0,corrected:true,min:5}),true);});
test("capture skips empty evidence and excludes unrelated files",()=>{
  assert.equal(transcript([{type:"message",message:{role:"assistant",content:"An answer"}}]),null);
  const snapshot=transcript([{type:"message",message:{role:"user",content:"SQLite migration"}}]);
  assert.deepEqual(rankSkills(snapshot.query,[
    {name:"database",text:"A SQLite backup"},
    {name:"layout",text:"Frontend typography"},
  ]).map(skill=>skill.name),["database"]);
});
test("two stores share WAL state and stale proposals cannot overwrite",()=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-test-"));let a,b;
  try{
    a=new Store(join(dir,"state"),join(dir,"skills"));b=new Store(join(dir,"state"),join(dir,"skills"));
    const p=makePlan(name,create,a.originals(name));a.apply(p);
    const x=makePlan(name,{action:"update",ops:[{op:"append_section",file:"SKILL.md",heading:"New",content:"Extra information."}]},a.originals(name));
    const y=makePlan(name,{action:"update",ops:[{op:"append_section",file:"SKILL.md",heading:"Other",content:"Other information."}]},b.originals(name));
    a.recordRead(name);b.recordRead(name);assert.equal(a.db.prepare("SELECT reads FROM skill_meta WHERE name=?").get(name).reads,2);
    a.apply(x);assert.throws(()=>b.apply(y),/Stale/);assert.match(a.read(name+"/SKILL.md"),/Extra information/);
    const undo=a.undoPlan();a.apply(undo);assert.equal(a.read(name+"/SKILL.md"),p.files[0].after);assert.match(a.historyLog(),/autolearn\(undo\)/);
  }finally{a?.close();b?.close();rmSync(dir,{recursive:true,force:true});}
});
test("journal recovers a two-file operation exactly once at each interruption point",async t=>{
  for(const phase of ["prepared","first-file-written","audit-committed"]){
    await t.test(phase,()=>{
      const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-recovery-"));let a;
      const state=join(dir,"state"),skills=join(dir,"skills"),id="fixture-op";
      try{
        a=new Store(state,skills);
        a.apply(makePlan(name,create,a.originals(name)));
        const plan=makePlan(name,{action:"update",ops:[{
          op:"create_reference",file:"references/details.md",content:"A fixture detail.\n",
        }]},a.originals(name));
        const proposal=a.stage("skill",{plan});
        a.db.prepare("INSERT INTO operations(id,created,phase,payload,proposal_id) VALUES(?,?,?,?,?)")
          .run(id,Date.now(),"prepared",JSON.stringify(plan),proposal);
        if(phase!=="prepared"){
          const first=plan.files[0];
          a.write(first.file,first.after,first.baseHash);
        }
        if(phase==="audit-committed"){
          const second=plan.files[1];
          a.write(second.file,second.after,second.baseHash);
          a.commit(id,plan);
        }
        assert.equal(a.discard(proposal),false);
        a.close();a=undefined;
        a=new Store(state,skills);
        for(const file of plan.files)assert.equal(a.read(file.file),file.after);
        assert.equal(a.db.prepare("SELECT phase FROM operations WHERE id=?").get(id).phase,"finalized");
        assert.equal(a.db.prepare("SELECT status FROM proposals WHERE id=?").get(proposal).status,"applied");
        a.recover();
        assert.equal(a.historyLog().split("\n").length,2);
      }finally{a?.close();rmSync(dir,{recursive:true,force:true});}
    });
  }
});
test("rejects symlinked skills and scopes facts with TTL",()=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-facts-"));let s;
  try{
    s=new Store(join(dir,"state"),join(dir,"skills"));mkdirSync(join(dir,"external"));writeFileSync(join(dir,"external","SKILL.md"),initial);symlinkSync(join(dir,"external"),join(s.root,name),"dir");
    assert.throws(()=>s.originals(name));
    const a="repo:"+hash("a"),b="repo:"+hash("b");s.addFact({scope:a,content:"Synthetic runtime fixture",expires_at:Date.now()+10000,source:"test"});
    assert.equal(s.facts(a,"runtime").length,1);assert.equal(s.facts(b,"runtime").length,0);
    assert.throws(()=>s.addFact({scope:a,content:"expired runtime",expires_at:Date.now()-1,source:"test"}));
  }finally{s?.close();rmSync(dir,{recursive:true,force:true});}
});
test("delete and undo survive reopening the bare audit repository",()=>{
  const dir=fixtureDir("al-delete-");
  const open=()=>new Store(join(dir,"state"),join(dir,"skills"));
  let s=open();
  try{
    s.apply(makePlan(name,create,s.originals(name)));
    const file=name+"/SKILL.md",before=s.read(file);
    s.apply(makePlan(name,{action:"delete"},s.originals(name)));
    assert.equal(s.git(["ls-tree","-r","HEAD"]),"");
    s.close();s=open();
    assert.equal(s.read(file),null);
    s.apply(s.undoPlan());
    assert.equal(s.read(file),before);
    assert.equal(s.git(["show","HEAD:"+file]),before.trim());
    assert.equal(s.historyLog().split("\n").length,3);
  }finally{s.close();rmSync(dir,{recursive:true,force:true});}
});

test("recovery preserves an external edit made after preflight",()=>{
  const dir=fixtureDir("al-race-");
  const s=new Store(join(dir,"state"),join(dir,"skills"));
  try{
    s.apply(makePlan(name,create,s.originals(name)));
    const plan=makePlan(name,{action:"delete"},s.originals(name));
    s.db.prepare("INSERT INTO operations(id,created,phase,payload) VALUES(?,?,?,?)")
      .run("race",Date.now(),"prepared",JSON.stringify(plan));
    const read=s.read.bind(s);
    s.read=file=>{
      const value=read(file);
      s.read=read;
      writeFileSync(join(s.root,file),"External edit");
      return value;
    };
    assert.throws(()=>s.recover(),/Stale|conflict/);
    assert.equal(s.read(name+"/SKILL.md"),"External edit");
  }finally{s.close();rmSync(dir,{recursive:true,force:true});}
});

test("description updates preserve literal dollar sequences",()=>{
  const description="Use $& and $$ as placeholders";
  const plan=makePlan(name,{action:"update",ops:[{op:"update_description",description}]},new Map([["SKILL.md",initial]]));
  assert.equal(plan.files[0].after,initial.replace("Example",()=>JSON.stringify(description)));
});

test("a stale deletion preserves new references and invalid UTF-8 is never rewritten",()=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-originals-"));let s;
  try{
    s=new Store(join(dir,"state"),join(dir,"skills"));
    s.apply(makePlan(name,create,s.originals(name)));
    const deletion=makePlan(name,{action:"delete"},s.originals(name));
    const refs=join(s.root,name,"references");
    mkdirSync(refs);
    const reference=join(refs,"appendix.md");
    writeFileSync(reference,"A newly authored reference.");
    assert.throws(()=>s.apply(deletion),/other assets/);
    assert.match(s.read(name+"/SKILL.md"),/local fixture/);
    writeFileSync(reference,Buffer.from([0xff,0xfe]));
    assert.throws(()=>s.originals(name),/utf-8/i);
  }finally{s?.close();rmSync(dir,{recursive:true,force:true});}
});
