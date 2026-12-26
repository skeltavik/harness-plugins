import { readFileSync } from "node:fs";
const [baseline,current]=process.argv.slice(2).map(p=>JSON.parse(readFileSync(p,"utf8")));
const sum=o=>Object.values(o).reduce((a,b)=>a+b,0);
for(const c of current.catalogs){
  const b=baseline.catalogs.find(x=>x.profile===c.profile && x.rounds===c.rounds);
  if (!b) continue;
  const before=sum(b.tools)+sum(b.sections), after=sum(c.tools)+sum(c.sections);
  console.log(c.profile,c.rounds,"rounds; direct",b.direct,"->",c.direct,"bytes; fixed delta",after-before);
}
for (const h of current.histories) {
  const b=baseline.histories.find(x=>x.name===h.name && x.size===h.size && x.mode===h.mode);
  if (b && b.calls!==h.calls) console.log(h.name,h.size,h.mode,"pages",b.calls,"->",h.calls);
}
