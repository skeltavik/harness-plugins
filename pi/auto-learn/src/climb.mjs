import { build, replay } from "./replay.mjs";

function improves(control, candidate, noise) {
  return candidate.falseHits===0 &&
    candidate.success-control.success>Math.max(noise,control.total*0.05) &&
    control.passed.every((pass,i)=>!pass||candidate.passed[i]);
}

// A greedy search over previously staged edits. An accepted child's complete
// op list is always rebuilt against the original to reapply cumulative guards.
export function climb(base, moves, frozen, {maxCells=1024, maxEpochs=3, reader=undefined}={}) {
  if(!Number.isInteger(maxCells)||maxCells<1||maxCells>1024||
    !Number.isInteger(maxEpochs)||maxEpochs<1||maxEpochs>3||
    !moves.length||moves.length>6)throw Error("Invalid search limits");
  const {search,holdout}=frozen;
  const report={protocol:1,base:base.version,suite:frozen.digest,cells:0,bytes:0,epochs:[],accepted:[],
    verdict:"no-improvement"};
  const score=(arm,cases)=>{
    if(report.cells+cases.length>maxCells)throw Error("Replay budget exhausted");
    report.cells+=cases.length;
    report.bytes+=arm.bytes*cases.length;
    return replay(arm,cases,reader);
  };
  const initial=score(base,search),repeat=score(base,search);
  const noise=initial.passed.filter((pass,i)=>pass!==repeat.passed[i]).length;
  Object.assign(report,{initial,repeat,noise});
  let leader={arm:base},ops=[];
  const reserve=2*holdout.length;
  for(let epoch=0;epoch<maxEpochs;epoch++){
    const remaining=moves.map((_,i)=>i).filter(i=>!report.accepted.includes(i));
    if(!remaining.length)break;
    if(report.cells+(1+remaining.length)*search.length+reserve>maxCells){
      if(!ops.length)report.verdict="budget";
      break;
    }
    const control=score(leader.arm,search);
    const round={parent:leader.arm.version,control,trials:[]};
    report.epochs.push(round);
    let winner;
    for(const i of remaining){
      let child;
      try{child=build(base,[...ops,moves[i]]);}
      catch{round.trials.push({i,invalid:true});continue;}
      const result=score(child.arm,search);
      round.trials.push({i,version:child.arm.version,result});
      if(!improves(control,result,noise)||!improves(initial,result,noise))continue;
      if(!winner||result.success>winner.result.success||
        (result.success===winner.result.success&&child.arm.bytes<winner.child.arm.bytes))
        winner={i,child,result};
    }
    if(!winner)break;
    report.accepted.push(winner.i);
    ops.push(moves[winner.i]);
    leader=winner.child;
  }
  if(!ops.length)return {report};
  // Seal the finalist before reading either arm's holdout scores. There is
  // no path back into search, even if a different candidate might pass.
  report.finalist=leader.arm.version;
  const champion=score(base,holdout),challenger=score(leader.arm,holdout);
  report.validation={champion,challenger};
  if(!improves(champion,challenger,Math.ceil(noise*holdout.length/search.length))){
    report.verdict="holdout-rejected";
    return {report};
  }
  report.verdict="review";
  return {report,plan:leader.plan};
}
