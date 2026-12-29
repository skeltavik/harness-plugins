import { operations, sourceOf, type Source } from "../shared/metrics.ts";
import type { Report } from "./contract.ts";

// Never return arbitrary extension names (e.g. MCP server names), section keys
// (possibly file paths), arguments, raw samples or personal memory activity.
const names=new Set(["codemode","ask_user_question","async_workload","auto_learn", "lore","codex_compact","goal",
  "show_screenshot","render_ui","show_connected_ui","proton_pass","todo","web_search","load_skill","read","write","edit","bash"]);
type Catalog={tools:readonly {name:string;description:string;parameters:unknown}[];sections:readonly unknown[]};
export function diagnostics(extensions:Iterable<{value:object}>,agent?:Catalog,disabled=false):Report {
  const report:Report={version:1,state:disabled?"disabled":"unavailable",tools:[],sections:0,dropped:0,groups:[]};
  if(disabled || !agent)return report;
  let partial=false, other=0;
  report.sections=agent.sections.length;
  for(const {name,description,parameters} of agent.tools){
    try{
      const bytes=Buffer.byteLength(JSON.stringify({name,description,parameters}));
      if(names.has(name))report.tools.push({name,bytes});else other+=bytes;
    } catch {partial=true}
  }
  if(other)report.tools.push({name:"other",bytes:other});
  const rows:ReturnType<Source>["rows"]=[];
  const seen=new Set<Source>();
  for(const {value} of extensions){
    try {
      const read=sourceOf(value);
      if(!read || seen.has(read))continue;
      seen.add(read);
      const data=read();
      if(data.rows.some(r=>r.operation==="memory.recall"))continue;
      report.dropped+=data.dropped;
      rows.push(...data.rows);
    } catch {partial=true}
  }
  for(const operation of operations){
    if(operation==="memory.recall")continue;
    const group=rows.filter(r=>r.operation===operation).sort((a,b)=>a.ms-b.ms);
    if(!group.length)continue;
    const sum=(f:(r:typeof group[number])=>number)=>group.reduce((n,r)=>n+f(r),0);
    const outcomes=(s:string)=>sum(r=>Number(r.outcome===s));
    const quantile=(q:number)=>group[Math.ceil(group.length*q)-1].ms;
    report.groups.push({operation,samples:group.length,count:sum(r=>r.count),median:quantile(.5),p95:quantile(.95),
      timeouts:outcomes("timeout"),cancelled:outcomes("cancelled"),failed:outcomes("failed"),fallback:outcomes("fallback"),
      tokens:sum(r=>r.tokens??0),missing:sum(r=>Number(r.tokens===undefined)),
      micros:sum(r=>r.micros??0),unpriced:sum(r=>Number(r.micros===undefined))});
  }
  report.state=partial||report.dropped?"partial":report.groups.length?"ready":seen.size?"empty":"unavailable";
  return report;
}
