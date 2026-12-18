import extension from "../src/index.ts";

// The extension resolves its state and skill paths synchronously at
// registration. Never let a developer's overrides redirect a fixture.
export default function disposable(pi,agentDir,...adapters){
  if(!agentDir)throw Error("A disposable agent directory is required");
  const names=["AUTOLEARN_HOME","AUTOLEARN_SKILLS_DIR"];
  const saved=names.map(name=>process.env[name]);
  try{
    for(const name of names)delete process.env[name];
    return extension(pi,agentDir,...adapters);
  }finally{
    for(const [i,name] of names.entries())if(saved[i]!==undefined)process.env[name]=saved[i];
  }
}
