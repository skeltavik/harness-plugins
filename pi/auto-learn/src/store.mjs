import { approvedCues, cueMatch, standingLookup } from "./local-cues.mjs";
import { conflictingFacts, relation } from "./knowledge.mjs";
import { validatePromotion } from "./experiment.mjs";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync,lstatSync,fstatSync,readFileSync,readdirSync,openSync,closeSync,writeFileSync,fsyncSync,renameSync,unlinkSync,chmodSync,constants,mkdtempSync,rmSync,realpathSync } from "node:fs";
import { eligibleQuestion } from "./compare.mjs";
import { defaults, validateThresholds } from "./thresholds.mjs";
import { createHmac, randomUUID, randomBytes } from "node:crypto";
import { calibrate, decideRecall, feedbackMatch, signature } from "./recall.mjs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { hash,skillName,relativeFile,planFromFiles } from "./patch.mjs";
import { deterministic,planText } from "./security.mjs";

function stat(p){try{return lstatSync(p);}catch(e){if(e.code==="ENOENT")return null;throw e;}}
function directory(p,create=false){
  const s=stat(p);if(!s&&create){try{mkdirSync(p,{mode:0o700});syncDir(path.dirname(p));}catch(e){if(e.code!=="EEXIST")throw e;}return directory(p);}
  if(!s||!s.isDirectory()||s.isSymbolicLink())throw Error("Unsafe managed directory");
}
function validateFile(s){if(!s.isFile()||s.nlink!==1||s.size>64000)throw Error("Unsafe managed file");return s;}
function regular(p){const s=stat(p);return s?validateFile(s):null;}
function syncDir(p){const fd=openSync(p,constants.O_RDONLY);try{fsyncSync(fd);}finally{closeSync(fd);}}
const utf8=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
export function validExpiry(value){
  return value===null||(Number.isSafeInteger(value)&&value>Date.now()&&value<=8_640_000_000_000_000);
}
export const FACT_LOOKUP_LIMIT=8;
export class Store {
  constructor(stateDir,root){
    mkdirSync(stateDir,{recursive:true,mode:0o700});this.stateDir=realpathSync(stateDir);
    this.root=path.resolve(root);mkdirSync(path.dirname(this.root),{recursive:true,mode:0o700});directory(this.root,true);
    if(realpathSync(this.root)!==this.root)throw Error("Managed root resolves through symlinks");
    const dbPath=path.join(this.stateDir,"autolearn.db");
    const existing=stat(dbPath);if(existing&&(!existing.isFile()||existing.nlink!==1))throw Error("Unsafe database");
    const fd=openSync(dbPath,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);closeSync(fd);chmodSync(dbPath,0o600);
    this.db=new DatabaseSync(dbPath);
    this.db.exec("PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;"+
      "CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY,value TEXT NOT NULL);"+
      "CREATE TABLE IF NOT EXISTS skill_meta(name TEXT PRIMARY KEY,reads INTEGER NOT NULL DEFAULT 0,causal_errors INTEGER NOT NULL DEFAULT 0,updates INTEGER NOT NULL DEFAULT 0,last_read_at INTEGER,last_updated_at INTEGER);"+
      "CREATE TABLE IF NOT EXISTS writer_skills(scope TEXT NOT NULL,writer TEXT NOT NULL,name TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(scope,writer,name));"+
      "CREATE TABLE IF NOT EXISTS proposals(id TEXT PRIMARY KEY,created INTEGER NOT NULL,kind TEXT NOT NULL,status TEXT NOT NULL,payload TEXT NOT NULL);"+
      "CREATE TABLE IF NOT EXISTS pending_candidates(session_id TEXT NOT NULL,entry_id TEXT NOT NULL,created INTEGER NOT NULL,transcript_hash TEXT NOT NULL,signals TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(session_id,entry_id));"+
      "CREATE TABLE IF NOT EXISTS facts(id TEXT PRIMARY KEY,scope TEXT NOT NULL,content TEXT NOT NULL,verified_at INTEGER NOT NULL,expires_at INTEGER,source TEXT NOT NULL,dismissed INTEGER NOT NULL DEFAULT 0);"+
      "CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(id UNINDEXED,content);"+
      "CREATE TABLE IF NOT EXISTS recall_examples(scope TEXT NOT NULL,signature TEXT NOT NULL,label TEXT NOT NULL,origin TEXT NOT NULL,PRIMARY KEY(scope,signature));"+
      "CREATE TABLE IF NOT EXISTS recall_cues(scope TEXT NOT NULL,signature TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(scope,signature),FOREIGN KEY(scope,signature) REFERENCES recall_examples(scope,signature) ON DELETE CASCADE);"+
      "CREATE TABLE IF NOT EXISTS recall_intents(scope TEXT NOT NULL,signature TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(scope,signature),FOREIGN KEY(scope,signature) REFERENCES recall_examples(scope,signature) ON DELETE CASCADE);"+
      "CREATE TABLE IF NOT EXISTS recall_aliases(scope TEXT NOT NULL,signature TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(scope,signature,digest),FOREIGN KEY(scope,signature) REFERENCES recall_intents(scope,signature) ON DELETE CASCADE);"+
      "CREATE TABLE IF NOT EXISTS recall_questions(scope TEXT NOT NULL,signature TEXT NOT NULL,grant_id TEXT NOT NULL,question TEXT NOT NULL,PRIMARY KEY(scope,signature),FOREIGN KEY(scope,signature) REFERENCES recall_examples(scope,signature) ON DELETE CASCADE);"+
      "CREATE TABLE IF NOT EXISTS recall_confirmations(scope TEXT NOT NULL,signature TEXT NOT NULL,method TEXT NOT NULL,stamp TEXT NOT NULL,PRIMARY KEY(scope,signature),FOREIGN KEY(scope,signature) REFERENCES recall_questions(scope,signature) ON DELETE CASCADE);"+
      "CREATE TRIGGER IF NOT EXISTS recall_dispute AFTER UPDATE OF label ON recall_examples WHEN OLD.label<>NEW.label BEGIN DELETE FROM recall_confirmations WHERE scope=OLD.scope AND signature=OLD.signature; END;"+
      "CREATE TRIGGER IF NOT EXISTS recall_revision AFTER UPDATE ON facts BEGIN DELETE FROM recall_questions WHERE (scope,signature) IN (SELECT scope,signature FROM recall_examples WHERE label=OLD.id); END;"+
      "CREATE TRIGGER IF NOT EXISTS recall_deletion AFTER DELETE ON facts BEGIN DELETE FROM recall_questions WHERE (scope,signature) IN (SELECT scope,signature FROM recall_examples WHERE label=OLD.id); END;"+
      "CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,created INTEGER NOT NULL,phase TEXT NOT NULL,payload TEXT NOT NULL,commit_sha TEXT,proposal_id TEXT UNIQUE);");
    this.history=path.join(this.stateDir,"history.git");
    this.tx(()=>{const prev=this.get("managed-root",null);if(prev&&prev!==this.root)throw Error("Managed root changed; explicit migration required");this.set("managed-root",this.root);this.initGit();});
    this.recover();
  }
  close(){this.db.close();}
  tx(fn){this.db.exec("BEGIN IMMEDIATE");try{const result=fn();this.db.exec("COMMIT");return result;}catch(e){this.db.exec("ROLLBACK");throw e;}}
  get(key,fallback){const r=this.db.prepare("SELECT value FROM kv WHERE key=?").get(key);return r?JSON.parse(r.value):fallback;}
  set(key,value){this.db.prepare("INSERT INTO kv VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key,JSON.stringify(value));}
  read(rel){
    const [name,...parts]=rel.split("/");skillName(name);const file=relativeFile(parts.join("/"));
    directory(this.root);const dir=path.join(this.root,name);if(!stat(dir))return null;directory(dir);
    if(file!=="SKILL.md"){const refs=path.join(dir,"references");if(!stat(refs))return null;directory(refs);}
    const full=path.join(dir,file);if(!regular(full))return null;const fd=openSync(full,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      validateFile(fstatSync(fd));
      const bytes=readFileSync(fd);
      if(bytes.length>64000||bytes.includes(0))throw Error("Unsafe managed content");
      return utf8.decode(bytes);
    }finally{closeSync(fd);}
  }
  originals(name){
    skillName(name);
    /** @type {Map<string, string | null>} */
    const out=new Map();
    const dir=path.join(this.root,name);if(!stat(dir))return out;directory(dir);
    const router=this.read(name+"/SKILL.md");if(router!==null)out.set("SKILL.md",router);
    for(const item of readdirSync(dir)){
      if(item==="SKILL.md")continue;
      if(item!=="references"){out.set("asset:"+item,null);continue;}
      const refs=path.join(dir,item);directory(refs);
      for(const f of readdirSync(refs)){try{relativeFile("references/"+f);}catch{out.set("asset:references/"+f,null);continue;}out.set("references/"+f,this.read(name+"/references/"+f));}
    }
    // A prior deletion leaves an empty directory; it is safe to recreate only an empty skill.
    return out;
  }
  names(){directory(this.root);return readdirSync(this.root).filter(n=>{try{skillName(n);return this.read(n+"/SKILL.md")!==null;}catch{return false;}});}
  writerSkills(scope,writer){
    return this.db.prepare("SELECT name,digest FROM writer_skills WHERE scope=? AND writer=? ORDER BY name").all(scope,writer)
      .flatMap(row=>typeof row.name==="string"&&typeof row.digest==="string"?[{name:row.name,digest:row.digest}]:[]);
  }
  allowWriterSkill(scope,writer,name,digest){
    this.db.prepare("INSERT INTO writer_skills VALUES(?,?,?,?) ON CONFLICT(scope,writer,name) DO UPDATE SET digest=excluded.digest").run(scope,writer,name,digest);
  }
  revokeWriterSkill(scope,name){
    this.db.prepare("DELETE FROM writer_skills WHERE scope=? AND name=?").run(scope,name);
  }
  recordRead(name){skillName(name);this.db.prepare("INSERT INTO skill_meta(name,reads,last_read_at) VALUES(?,1,?) ON CONFLICT(name) DO UPDATE SET reads=reads+1,last_read_at=excluded.last_read_at").run(name,Date.now());}
  stage(kind,payload){
    const encoded=JSON.stringify(payload);
    if(deterministic(encoded).status!=="clean")throw Error("Blocked proposal");
    const id=randomUUID();this.db.prepare("INSERT INTO proposals VALUES(?,?,?,?,?)").run(id,Date.now(),kind,"pending",encoded);return id;
  }
  /** @param {string | null} [scope] */
  proposals(scope){
    return this.db.prepare("SELECT id,kind,payload FROM proposals WHERE status='pending' ORDER BY created,id").all().flatMap(row=>{
      if(typeof row.id!=="string"||typeof row.kind!=="string"||typeof row.payload!=="string")return [];
      const payload=JSON.parse(row.payload);
      if(scope!==undefined&&(scope===null?payload.scope!==undefined:payload.scope!==scope))return [];
      return [{id:row.id,kind:row.kind,payload}];
    });
  }
  // Behavior drafts have no Apply action. Keep them available for inspection
  // without asking users to process them alongside facts and skills.
  reviewQueue(scope,behavior=false){
    return this.proposals(scope).filter(p=>(p.kind==="behavior")===behavior);
  }
  discard(id){
    return this.db.prepare("UPDATE proposals SET status='discarded' WHERE id=? AND status='pending' AND NOT EXISTS (SELECT 1 FROM operations WHERE proposal_id=?)").run(id,id).changes===1;
  }
  pending(session,entry,digest,signals){this.db.prepare("INSERT OR IGNORE INTO pending_candidates VALUES(?,?,?,?,?,'pending')").run(session,entry,Date.now(),digest,JSON.stringify(signals));}
  finish(session,entry,status){this.db.prepare("UPDATE pending_candidates SET status=? WHERE session_id=? AND entry_id=?").run(status,session,entry);}
  gitEnv(extra={}){return {PATH:process.env.PATH??"/usr/bin:/bin",HOME:this.stateDir,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_AUTHOR_NAME:"Auto-Learn",GIT_AUTHOR_EMAIL:"autolearn@localhost",GIT_COMMITTER_NAME:"Auto-Learn",GIT_COMMITTER_EMAIL:"autolearn@localhost",...extra};}
  initGit(){
    if(stat(this.history)){directory(this.history);if(!stat(path.join(this.history,"HEAD"))?.isFile())throw Error("Invalid audit repository");return;}
    const r=spawnSync("git",["init","--bare","--initial-branch=main",this.history],{encoding:"utf8",env:this.gitEnv()});
    if(r.status!==0)throw Error("Git initialization failed");chmodSync(this.history,0o700);
  }
  git(args,input,extra={},allow=false){
    const r=spawnSync("git",["--git-dir="+this.history,...args],{input,encoding:"utf8",maxBuffer:2_000_000,env:this.gitEnv(extra)});
    if(r.status!==0){if(allow)return null;throw Error("Local Git operation failed");}return r.stdout.trim();
  }
  head(){return this.git(["rev-parse","--verify","refs/heads/main"],undefined,{},true);}
  historyLog(){return this.git(["log","--format=%h %s","-n","10","refs/heads/main"],undefined,{},true)??"";}
  commit(id,plan){
    const head=this.head();
    if(head&&this.git(["show","-s","--format=%B",head]).split("\n").includes("Operation-ID: "+id))return head;
    const tmp=mkdtempSync(path.join(this.stateDir,"index-"));
    try{
      const env={GIT_INDEX_FILE:path.join(tmp,"index")};
      if(head)this.git(["read-tree",head],undefined,env);
      // --force-remove needs a working tree. Feed the entire patch to the
      // private index instead, including mode-zero records for deletions.
      const zero="0".repeat(head?.length??40);
      const records=plan.files.map(f=>{
        const entry=f.after===null?"0 "+zero:"100644 "+this.git(["hash-object","-w","--stdin"],f.after);
        return entry+"\t"+f.file+"\0";
      });
      this.git(["update-index","-z","--index-info"],records.join(""),env);
      const tree=this.git(["write-tree"],undefined,env);
      const commit=this.git(["commit-tree",tree,...(head?["-p",head]:[])],"autolearn("+plan.action+"): "+plan.name+"\n\nOperation-ID: "+id+"\n");
      this.git(["update-ref","refs/heads/main",commit,head??"0".repeat(40)]);return commit;
    }finally{rmSync(tmp,{recursive:true,force:true});}
  }
  write(rel,value,expected){
    const [name,...parts]=rel.split("/");skillName(name);const file=relativeFile(parts.join("/"));
    const old=this.read(rel);if(hash(old)!==expected)throw Error("Stale file during apply");if(old===value)return;
    const dir=path.join(this.root,name);directory(dir,true);const parent=file==="SKILL.md"?dir:path.join(dir,"references");directory(parent,true);
    const full=path.join(dir,file);
    if(value===null){regular(full);unlinkSync(full);syncDir(parent);return;}
    const tmp=path.join(parent,".autolearn-"+randomUUID()+".tmp");
    try{
      const fd=openSync(tmp,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
      try{writeFileSync(fd,value,"utf8");fsyncSync(fd);}finally{closeSync(fd);}
      if(hash(this.read(rel))!==expected)throw Error("Stale file during apply");
      renameSync(tmp,full);syncDir(parent);
    }finally{if(stat(tmp))unlinkSync(tmp);}
  }
  /** @param {ReturnType<typeof planFromFiles>} plan @param {string | null} [proposalId] */
  apply(plan,proposalId=null){
    if(deterministic(planText(plan)).status!=="clean")throw Error("Blocked operation");
    const id=randomUUID();
    this.tx(()=>{
      this.reconcileLocked();
      if(proposalId){
        const p=this.db.prepare("SELECT status,kind,payload FROM proposals WHERE id=?").get(proposalId);
        if(p?.status!=="pending"||p.kind!=="skill")throw Error("Proposal no longer pending");
        const payload=JSON.parse(p.payload);
        if(JSON.stringify(payload.plan)!==JSON.stringify(plan))throw Error("Stale reviewed plan");
        if(payload.experiment)validatePromotion(this,proposalId,payload);
      }
      if(plan.action==="create"&&this.originals(plan.name).size)throw Error("Stale create; skill already exists");
      if(plan.action==="delete"){
        const current=this.originals(plan.name);
        if(current.size!==1||!current.has("SKILL.md"))throw Error("Stale delete; skill contains other assets or is missing");
      }
      for(const f of plan.files)if(hash(this.read(f.file))!==f.baseHash)throw Error("Stale patch; regenerate and review");
      this.db.prepare("INSERT INTO operations(id,created,phase,payload,proposal_id) VALUES(?,?,?,?,?)").run(id,Date.now(),"prepared",JSON.stringify(plan),proposalId);
    });
    this.recover();return id;
  }
  recover(){return this.tx(()=>this.reconcileLocked());}
  reconcileLocked(){
    for(const row of this.db.prepare("SELECT * FROM operations WHERE phase='prepared' ORDER BY created,id").all()){
      const p=JSON.parse(row.payload);
      if(deterministic(planText(p)).status!=="clean")throw Error("Unsafe journal content; manual recovery required");
      // Preflight every file before writing any. A later edit must not
      // become the expected base merely because recovery reread it.
      const pending=p.files.filter(f=>{
        const h=hash(this.read(f.file));
        if(h!==f.baseHash&&h!==f.afterHash)throw Error("Journal conflict; external change preserved");
        return h!==f.afterHash;
      });
      for(const f of pending)this.write(f.file,f.after,f.baseHash);
      const commit=this.commit(row.id,p);
      this.db.prepare("UPDATE operations SET phase='finalized',commit_sha=? WHERE id=?").run(commit,row.id);
      if(row.proposal_id)this.db.prepare("UPDATE proposals SET status='applied' WHERE id=?").run(row.proposal_id);
      this.db.prepare("INSERT INTO skill_meta(name,updates,last_updated_at) VALUES(?,1,?) ON CONFLICT(name) DO UPDATE SET updates=updates+1,last_updated_at=excluded.last_updated_at").run(p.name,Date.now());
    }
  }
  latestPromotion(scope){
    const row=this.db.prepare("SELECT * FROM operations WHERE phase='finalized' ORDER BY rowid DESC LIMIT 1").get();if(!row)return null;
    if(row.proposal_id){
      const source=this.db.prepare("SELECT payload FROM proposals WHERE id=?").get(row.proposal_id);
      const payload=source&&JSON.parse(source.payload);
      if(payload?.experiment){
        if(payload.scope!==scope)throw Error("Promotion belongs to another project");
        if(!payload.rollback)return skillName(payload.plan.name);
      }
    }
    return null;
  }
  undoPlan(){
    const row=this.db.prepare("SELECT * FROM operations WHERE phase='finalized' ORDER BY rowid DESC LIMIT 1").get();if(!row)return null;
    const p=JSON.parse(row.payload);
    return planFromFiles(p.name,"undo",p.files.map(f=>({file:f.file,before:f.after,after:f.before})));
  }
  conflicts(scope){
    return conflictingFacts(this.db.prepare("SELECT id,content FROM facts WHERE (scope=? OR scope='global') AND dismissed=0 AND (expires_at IS NULL OR expires_at>?)").iterate(scope,Date.now()));
  }
  factIssue(scope,content,includePending=false){
    const active=this.db.prepare("SELECT content FROM facts WHERE (scope=? OR scope='global') AND dismissed=0 AND (expires_at IS NULL OR expires_at>?)").iterate(scope,Date.now());
    let duplicate=false;
    for(const row of active){
      const match=relation(content,row.content);
      if(match==="conflict")return match;
      if(match==="duplicate")duplicate=true;
    }
    if(includePending){
      for(const p of this.proposals(scope)){
        if(p.kind!=="fact")continue;
        const match=relation(content,p.payload.content);
        if(match==="conflict")return match;
        if(match==="duplicate")duplicate=true;
      }
    }
    return duplicate?"duplicate":undefined;
  }
  /** @param {{scope: string, content: string, expires_at?: number | null, source: string}} fact @param {string | null} [proposalId] @param {string | null} [question] @param {string | string[]} [intent] */
  addFact({scope,content,expires_at=null,source},proposalId=null,question=null,intent=undefined,grant=""){
    if(!/^(?:global|repo:[a-f0-9]{64})$/.test(scope)||typeof content!=="string"||!content.trim()||content.length>600||content.split("\n").length>3||deterministic(content).status!=="clean"||!validExpiry(expires_at))throw Error("Invalid fact");
    return this.tx(()=>{
      if(proposalId){
        const row=this.db.prepare("SELECT payload FROM proposals WHERE id=? AND kind='fact' AND status='pending'").get(proposalId);
        if(!row)throw Error("Proposal no longer pending");
        const staged=JSON.parse(row.payload);
        if(staged.scope!==scope||staged.content!==content||(staged.expires_at??null)!==expires_at)throw Error("Stale reviewed fact");
      }
      if(question!==null){
        const existing=this.db.prepare("SELECT id FROM facts WHERE scope=? AND content=? AND expires_at IS NULL AND dismissed=0 ORDER BY rowid DESC LIMIT 1").get(scope,content);
        if(typeof existing?.id==="string"){this.fitFeedback(scope,existing.id,question,false,intent,grant);return existing.id;}
      }
      if(this.factIssue(scope,content)==="conflict")throw Error("Contradictory fact requires explicit resolution");
      const id=randomUUID();
      this.db.prepare("INSERT INTO facts VALUES(?,?,?,?,?,?,0)").run(id,scope,content,Date.now(),expires_at,source);
      this.db.prepare("INSERT INTO facts_fts VALUES(?,?)").run(id,content);
      if(question!==null)this.fitFeedback(scope,id,question,false,intent,grant);
      if(proposalId)this.db.prepare("UPDATE proposals SET status='applied' WHERE id=?").run(proposalId);
      return id;
    });
  }
  facts(scope,query){
    const terms=(query.match(/[\p{L}\p{N}]{2,}/gu)??[]).slice(0,20).map(t=>'"'+t+'"');
    if(!terms.length)return [];
    return this.db.prepare("SELECT f.* FROM facts_fts JOIN facts f ON f.id=facts_fts.id WHERE facts_fts MATCH ? AND f.dismissed=0 AND (f.scope=? OR f.scope='global') AND (f.expires_at IS NULL OR f.expires_at>?) ORDER BY bm25(facts_fts) LIMIT ?").all(terms.join(" OR "),scope,Date.now(),FACT_LOOKUP_LIMIT)
      .flatMap(row=>typeof row.id==="string"&&typeof row.content==="string"?[{...row,id:row.id,content:row.content}]:[]);
  }
  feedbackCandidates(scope,query){
    const hits=this.facts(scope,query);
    // FTS can miss translations and scripts without spaces. Fill the bounded
    // candidate set from recent reviewed facts for the session model to compare.
    const recent=this.db.prepare("SELECT id,content FROM facts WHERE dismissed=0 AND (scope=? OR scope='global') AND (expires_at IS NULL OR expires_at>?) ORDER BY verified_at DESC,rowid DESC LIMIT 8").all(scope,Date.now());
    const candidates=new Map();
    for(const fact of [...hits,...recent]){
      if(typeof fact.id==="string"&&typeof fact.content==="string"&&deterministic(fact.content).status==="clean")
        candidates.set(fact.id,{id:fact.id,content:fact.content});
    }
    return [...candidates.values()].slice(0,8);
  }
  searchCandidates(scope,query){
    // A direct fact search must not bypass an existing label or disagreement.
    const key=this.get("recall-key",null);
    const example=key&&signature(query,key,scope);
    if(example&&this.db.prepare("SELECT 1 FROM recall_examples WHERE scope=? AND signature=?").get(scope,JSON.stringify(example)))return [];
    return this.feedbackCandidates(scope,query);
  }
  suggestFeedback(scope,question,text,{explicit=false,reviewGrant=""}={}){
    // No persistent key or example until the user actually chooses to teach.
    const key=this.get("recall-key",null);
    const example=signature(question,key??"",scope);
    if(!example)return;
    const grant=this.comparison(scope);
    if(reviewGrant&&grant.id===reviewGrant&&grant.adaptive===true&&!standingLookup(text,false))return;
    const candidate=feedbackMatch(text,this.feedbackCandidates(scope,text));
    if(!candidate||explicit||!key)return candidate;
    const old=this.db.prepare(`SELECT e.label,c.stamp FROM recall_examples e
      LEFT JOIN recall_confirmations c USING(scope,signature)
      WHERE e.scope=? AND e.signature=?`).get(scope,JSON.stringify(example));
    if(!old)return candidate;
    // A new explicit review can establish missing provenance. Automatic
    // suggestions cannot upgrade a label, nor can a repeated vote do so.
    if(reviewGrant&&grant.id===reviewGrant&&grant.adaptive===true&&old.label!=="disputed"&&
      (!old.stamp||old.label!==candidate.id))return candidate;
  }
  /** @param {string | string[]} [intent] */
  linkSuggestion(scope,question,text,candidate,intent="",options={},grant=""){
    return this.#saveLink(scope,question,text,candidate,intent,options,grant,null);
  }
  // Invoked only by the two interactive approval handlers. In particular
  // legacy reviewed:true, tool calls and judged links cannot issue a receipt.
  /** @param {string | string[]} [intent] */
  confirmLink(scope,question,text,candidate,intent="",method="",grant=""){
    if(method!=="feedback"&&method!=="suggestion")return false;
    return !!this.#saveLink(scope,question,text,candidate,intent,
      {explicit:method==="feedback",reviewed:true,reviewGrant:grant},grant,method);
  }
  #saveLink(scope,question,text,candidate,intent,options,grant,method){
    return this.tx(()=>{
      if(method&&grant&&grant!==this.comparison(scope).id)return false;
      const fresh=this.suggestFeedback(scope,question,text,options);
      if(!fresh||fresh.id!==candidate.id||fresh.content!==candidate.content)return false;
      const fit=this.fitFeedback(scope,fresh.id,question,true,intent,grant);
      if(options.reviewed){
        const key=this.get("recall-key",null);
        const encoded=JSON.stringify(signature(question,key,scope));
        const access=this.comparison(scope);
        if(method&&grant&&grant===access.id&&access.adaptive===true&&
          standingLookup(question,true)){
          // A collision of normalized signatures must never certify a
          // different saved question, grant, label or a disputed example.
          const row=this.db.prepare(`SELECT e.label FROM recall_questions q
            JOIN recall_examples e USING(scope,signature)
            WHERE q.scope=? AND q.signature=? AND q.grant_id=? AND q.question=?`)
            .get(scope,encoded,grant,question);
          const stamp=row?.label===fresh.id&&this.#stamp(scope,key,grant,question,fresh.id,method);
          if(stamp)this.db.prepare("INSERT OR REPLACE INTO recall_confirmations VALUES(?,?,?,?)")
            .run(scope,encoded,method,stamp);
        }
        const cues=approvedCues(question,text,fresh.content,key,scope);
        if(cues)this.db.prepare("INSERT OR IGNORE INTO recall_cues VALUES(?,?,?)")
          .run(scope,encoded,JSON.stringify(cues));
      }
      return {inserted:fit?.inserted===true};
    });
  }
  /** @param {string | string[]} [intent] */
  teachRecall(scope,label,query,intent="",grant=""){
    return this.tx(()=>this.fitFeedback(scope,label,query,true,intent,grant));
  }
  // Called inside the same transaction as the label or the newly reviewed fact.
  /** @param {string | string[]} [intent] */
  fitFeedback(scope,label,query,requireExample=true,intent="",grant=""){
    if(deterministic(query).status!=="clean")throw Error("Unsuitable example");
    if(label!=="none"&&!this.activeFact(scope,label))throw Error("Select an active reviewed fact");
    let key=this.get("recall-key",null);
    if(!key){key=randomBytes(32).toString("hex");this.set("recall-key",key);}
    const example=signature(query,key,scope);
    if(!example){
      if(requireExample)throw Error("Question outside training bounds");
      return;
    }
    const encoded=JSON.stringify(example);
    const old=this.db.prepare("SELECT label FROM recall_examples WHERE scope=? AND signature=?").get(scope,encoded);
    if(old?.label==="disputed")return;
    if(old&&old.label!==label)label="disputed";
    // A repeat of the same verified label may repair a missing digest, but must
    // neither replace an earlier interpretation nor add another vote.
    const repeated=old?.label===label;
    if(!repeated)this.db.prepare("INSERT INTO recall_examples VALUES(?,?,?,'correction') ON CONFLICT(scope,signature) DO UPDATE SET label=excluded.label,origin=excluded.origin").run(scope,encoded,label);
    if(intent){
      const [primary,...aliases]=this.intentDigests(scope,intent);
      const inserted=this.db.prepare("INSERT OR IGNORE INTO recall_intents VALUES(?,?,?)").run(scope,encoded,primary);
      if(inserted.changes&&aliases.length){
        const add=this.db.prepare("INSERT INTO recall_aliases VALUES(?,?,?)");
        for(const digest of aliases)add.run(scope,encoded,digest);
      }
    }
    if(grant&&this.comparison(scope).id===grant&&eligibleQuestion(query)){
      this.db.prepare("INSERT OR IGNORE INTO recall_questions VALUES(?,?,?,?)").run(scope,encoded,grant,query);
      this.db.prepare("DELETE FROM recall_questions WHERE rowid IN (SELECT rowid FROM recall_questions WHERE scope=? ORDER BY rowid DESC LIMIT -1 OFFSET 24)").run(scope);
    }
    if(repeated)return;
    this.db.prepare("DELETE FROM recall_examples WHERE rowid IN (SELECT rowid FROM recall_examples WHERE scope=? ORDER BY rowid DESC LIMIT -1 OFFSET 256)").run(scope);
    const calibration=calibrate(this.recallExamples(scope));
    this.set("recall-order-model:"+scope,calibration);
    // Disputing an existing label recalibrates recall but adds no new link.
    return {...calibration,inserted:!old};
  }
  recallExamples(scope){
    return this.db.prepare("SELECT signature,label FROM recall_examples WHERE scope=? AND json_type(signature,'$.order')='array'").all(scope)
      .map(row=>({...JSON.parse(row.signature),label:row.label}));
  }
  // Automatic corrections are unverified hints, never reviewed facts, transferable
  // training examples or authority. Keep only the answer and a keyed exact lookup.
  correction(scope,question){
    const key=this.get("recall-key",null);
    const example=key&&signature(question,key,scope);
    if(example&&this.db.prepare("SELECT 1 FROM recall_examples WHERE scope=? AND signature=?").get(scope,JSON.stringify(example)))return;
    const memory=this.get("corrections:"+scope,null);
    if(!memory)return;
    const id=createHmac("sha256",memory.key).update(question.trim().normalize("NFC")).digest("hex");
    const content=memory.rows.find(row=>row.id===id)?.content;
    if(content&&deterministic(content).status==="clean"&&!this.factIssue(scope,content,true))return content;
  }
  rememberCorrection(scope,question,content){
    if(!standingLookup(question,true)||!standingLookup(content,false)||/[?？؟]/u.test(content))return;
    return this.tx(()=>{
      if(this.factIssue(scope,content,true))return;
      const name="corrections:"+scope;
      const {key,rows}=this.get(name,null)??{key:randomBytes(32).toString("hex"),rows:[]};
      const id=createHmac("sha256",key).update(question.trim().normalize("NFC")).digest("hex");
      const prior=rows.find(row=>row.id===id);
      // A disagreement withdraws the hint instead of replacing it silently.
      if(prior) {
        if(prior.content!==content)prior.content=null;
      }else rows.push({id,content});
      this.set(name,{key,rows:rows.slice(-64)});
      return !prior;
    });
  }
  clearRecall(scope){this.tx(()=>{
    this.set("recall-generation:"+scope,randomUUID());
    this.db.prepare("DELETE FROM kv WHERE key IN (?,?)").run("corrections:"+scope,"project-notes:"+scope);
    this.db.prepare("DELETE FROM recall_examples WHERE scope=?").run(scope);
    const grant=this.comparison(scope);
    if(grant.id)this.set("compare:"+scope,{...grant,id:randomUUID()});
    this.db.prepare("DELETE FROM kv WHERE key IN (?,?,?,?)").run("experiences:"+scope,"recall-order-model:"+scope,"recall-model:"+scope,"observe:"+scope);
  });}
  activeFact(scope,id){
    const row=this.db.prepare("SELECT content FROM facts WHERE id=? AND (scope=? OR scope='global') AND dismissed=0 AND (expires_at IS NULL OR expires_at>?)").get(id,scope,Date.now());
    return typeof row?.content==="string"?{content:row.content}:undefined;
  }
  comparison(scope){
    return this.get("compare:"+scope,{model:"",id:""});
  }
  setComparison(scope,model,adaptive=false){
    this.tx(()=>{
      this.db.prepare("DELETE FROM recall_questions WHERE scope=?").run(scope);
      this.set("compare:"+scope,{model,id:model?randomUUID():"",adaptive:!!model&&adaptive});
    });
  }
  #stamp(scope,key,grant,question,id,method){
    const fact=this.db.prepare(`SELECT scope,content,source,verified_at,expires_at FROM facts
      WHERE id=? AND (scope=? OR scope='global') AND dismissed=0 AND (expires_at IS NULL OR expires_at>?)`)
      .get(id,scope,Date.now());
    if(!fact||this.factIssue(scope,fact.content,true)==="conflict")return;
    return createHmac("sha256",key).update(JSON.stringify([
      "project-link-v1",scope,grant,question,id,method,fact
    ])).digest("hex");
  }
  // Old threshold records did not track which settings were chosen.
  // Never reinterpret an existing 3 as permission to use less evidence.
  fixedSupport(scope){
    const saved=this.get("thresholds:"+scope,null);
    if(saved&&(saved.fixedSupport!==false||saved.support!==defaults.support))
      return validateThresholds(saved).support;
  }
  adaptiveSupport(scope){
    return this.comparison(scope).adaptive===true&&this.fixedSupport(scope)===undefined;
  }
  setThresholds(scope,next,name){
    const key="thresholds:"+scope;
    if(name==="reset"){this.db.prepare("DELETE FROM kv WHERE key=?").run(key);return;}
    const old=this.get(key,null);
    this.set(key,{...validateThresholds(next),fixedSupport:name==="support"||!!(old&&old.fixedSupport!==false)});
  }
  comparisonBatch(scope,grant,query){
    if(!grant||grant!==this.comparison(scope).id||!eligibleQuestion(query))return;
    const key=this.get("recall-key",null);
    const input=key&&signature(query,key,scope);
    if(!input)return;
    const exact=this.db.prepare("SELECT label FROM recall_examples WHERE scope=? AND signature=?").get(scope,JSON.stringify(input));
    if(exact&&(exact.label==="none"||exact.label==="disputed"))return;
    const adaptive=this.adaptiveSupport(scope)&&standingLookup(query,true);
    const rows=this.db.prepare(`
      SELECT q.question,e.label,c.method,c.stamp FROM recall_questions q JOIN recall_examples e USING(scope,signature)
      LEFT JOIN recall_confirmations c USING(scope,signature)
      LEFT JOIN facts f ON f.id=e.label AND (f.scope=q.scope OR f.scope='global')
        AND f.dismissed=0 AND (f.expires_at IS NULL OR f.expires_at>?)
      WHERE q.scope=? AND q.grant_id=? AND (e.label IN ('none','disputed') OR f.id IS NOT NULL)
      ORDER BY q.rowid DESC LIMIT 24
    `).all(Date.now(),scope,grant).filter(row=>eligibleQuestion(row.question));
    const examples=[];
    for(const {question,label,method,stamp} of rows){
      const confirmed=adaptive&&Boolean(stamp)&&(method==="feedback"||method==="suggestion")&&
        stamp===this.#stamp(scope,key,grant,question,label,method);
      examples.push({question,label,confirmed});
    }
    const support=this.thresholds(scope).support;
    const counts=new Map();
    for(const {label} of examples){
      if(label!=="none"&&label!=="disputed")counts.set(label,(counts.get(label)??0)+1);
    }
    if(!examples.some(e=>e.confirmed)&&![...counts.values()].some(n=>n>=support))return;
    return {examples,support,exact:exact?.label};
  }
  thresholds(scope){
    return validateThresholds(this.get("thresholds:"+scope,defaults));
  }
  intentCoverage(scope){
    // Digests are one-way and model-bound. Count coverage across the project,
    // not readiness for any particular query or the currently selected model.
    const counts=this.db.prepare("SELECT count(i.digest) AS tagged,count(*)-count(i.digest) AS missing FROM recall_examples e LEFT JOIN recall_intents i USING(scope,signature) WHERE e.scope=? AND e.label NOT IN ('none','disputed')").get(scope);
    return {tagged:Number(counts?.tagged),missing:Number(counts?.missing)};
  }
  intentDigests(scope,intent){
    const keys=Array.isArray(intent)?intent:[intent];
    if(!keys.length||keys.length>5||keys.some(k=>typeof k!=="string"||!k))throw Error("Invalid semantic keys");
    const secret=this.get("recall-key",null);
    return [...new Set(keys)].map(key=>createHmac("sha256",secret).update("intent:v1\0").update(scope).update("\0").update(key).digest("hex"));
  }
  semanticFact(scope,query,intent){
    const key=this.get("recall-key",null);
    if(!key)return;
    const input=signature(query,key,scope);
    if(!input)return;
    // Never override even a single contrary label for this exact question.
    const known=this.db.prepare("SELECT label FROM recall_examples WHERE scope=? AND signature=?").get(scope,JSON.stringify(input));
    // Match whole pairs only. UNION counts each original question once even
    // when several aliases overlap; every conflicting label still gets a veto.
    const votes=this.db.prepare(`
      WITH keys AS (SELECT value FROM json_each(?)), matches AS (
        SELECT scope,signature FROM recall_intents WHERE scope=? AND digest IN keys
        UNION
        SELECT scope,signature FROM recall_aliases WHERE scope=? AND digest IN keys
      )
      SELECT label,count(*) AS n FROM matches JOIN recall_examples USING(scope,signature) GROUP BY label
    `).all(JSON.stringify(this.intentDigests(scope,intent)),scope,scope);
    if(votes.length!==1||Number(votes[0].n)<this.thresholds(scope).support)return;
    const label=votes[0].label;
    if(typeof label!=="string"||label==="none"||label==="disputed"||(known&&known.label!==label))return;
    return this.activeFact(scope,label);
  }
  /** @param {string | string[]} [intent] */
  recall(scope,query,intent=""){
    return this.lookup(scope,query,intent).facts;
  }
  localCandidate(scope,query){
    const key=this.get("recall-key",null);
    const input=key&&signature(query,key,scope);
    if(!input||this.db.prepare("SELECT 1 FROM recall_examples WHERE scope=? AND signature=?").get(scope,JSON.stringify(input)))return;
    const rows=this.db.prepare("SELECT data,label FROM recall_cues JOIN recall_examples USING(scope,signature) WHERE scope=?").all(scope);
    const label=cueMatch(query,key,scope,rows,this.thresholds(scope).support);
    return label?this.activeFact(scope,label):undefined;
  }
  /** @param {string | string[]} [intent] */
  lookup(scope,query,intent="",withCues=true){
    const modelKey="recall-order-model:"+scope;
    const model=this.db.prepare(`
      SELECT 1 FROM kv
      WHERE key=? AND json_extract(value,'$.threshold') IS NOT NULL
        AND EXISTS (SELECT 1 FROM recall_examples WHERE scope=? AND json_type(signature,'$.order')='array')
    `).get(modelKey,scope);
    if(model){
      const input=signature(query,this.get("recall-key",null),scope);
      // decideRecall rejects a different complete order length before comparing terms.
      // Keep that work in SQLite, and read the threshold with the examples so a
      // concurrent recalibration or reset cannot pair old thresholds with new rows.
      const rows=input?this.db.prepare(`
        SELECT json_extract(k.value,'$.threshold') AS threshold,e.signature,e.label
        FROM kv k JOIN recall_examples e ON e.scope=?
        WHERE k.key=? AND json_extract(k.value,'$.threshold') IS NOT NULL
          AND json_type(e.signature,'$.order')='array'
          AND json_array_length(e.signature,'$.order')=?
      `).all(scope,modelKey,input.order.length):[];
      const support=this.fixedSupport(scope);
      const examples=rows.map(row=>({...JSON.parse(row.signature),label:row.label}));
      const decision=rows.length?decideRecall(input,examples,rows[0].threshold,support):undefined;
      if(decision==="none")return {facts:[],linked:false,abstained:true};
      if(decision!==undefined){
        const fact=this.activeFact(scope,decision);
        if(fact)return {facts:[fact],linked:true};
      }
    }
    const lexical=this.facts(scope,query);
    if(lexical.length)return {facts:lexical,linked:false};
    const semantic=intent&&this.semanticFact(scope,query,intent);
    if(semantic)return {facts:[semantic],linked:true};
    // Enabling semantic lookup cannot reconstruct old questions. Until
    // this project has its first tagged example, retain local suggestions
    // for a valid lookup. Never override a semantic disagreement.
    const hint=withCues&&(!intent||!this.db.prepare("SELECT 1 FROM recall_intents WHERE scope=? LIMIT 1").get(scope))&&
      this.localCandidate(scope,query);
    return {facts:hint?[hint]:[],linked:false};
  }
  listFacts(scope){return this.db.prepare("SELECT id,scope,content,expires_at FROM facts WHERE dismissed=0 AND (scope=? OR scope='global') ORDER BY verified_at DESC").all(scope);}
  dismissFact(id,scope){this.db.prepare("UPDATE facts SET dismissed=1 WHERE id=? AND (scope=? OR scope='global')").run(id,scope);}
  pruneFacts(){return this.db.prepare("UPDATE facts SET dismissed=1 WHERE expires_at IS NOT NULL AND expires_at<=? AND dismissed=0").run(Date.now()).changes;}
}
