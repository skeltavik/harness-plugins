import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Helpers } from "./helpers.ts";

export type EmbeddingAdapters = ReadonlyMap<string,{
  identity:string;
  remote:boolean;
  embed(model:string, texts:readonly string[], signal:AbortSignal):Promise<number[][]|undefined>;
}>;
type Row={index?:number;embedding:number[]};

// Resolve the configured provider on each request. Never derive an endpoint
// from a model name or move an existing approval to a different URL.
export function embeddingEndpoint(ctx:ExtensionContext,spec:string,adapters?:EmbeddingAdapters){
  const provider=spec.split("/")[0];
  const transport=adapters?.get(provider);
  if(transport){
    if(!/^[-a-zA-Z0-9._:/]{1,160}$/.test(transport.identity)||typeof transport.remote!=="boolean")throw Error("Invalid adapter");
    return {endpoint:"adapter:"+transport.identity,remote:transport.remote};
  }
  const base=ctx.modelRegistry.getProvider(provider)?.baseUrl;
  if(!base)throw Error("Embedding provider unavailable");
  const url=new URL(base);
  const remote=!["127.0.0.1","[::1]","localhost"].includes(url.hostname);
  if((url.protocol!=="https:"&&(remote||url.protocol!=="http:"))||
    url.username||url.password||url.search||url.hash)throw Error("Invalid embedding endpoint");
  url.pathname=url.pathname.replace(/\/+$/,"")+"/embeddings";
  return {endpoint:url.href,remote};
}

export function approvedEndpoint(ctx:ExtensionContext,selection:Helpers,adapters?:EmbeddingAdapters){
  const {endpoint,remote}=embeddingEndpoint(ctx,selection.embedding,adapters);
  return endpoint===selection.endpoint&&remote===(selection.remote===true);
}

async function httpVectors(ctx:ExtensionContext,selection:Helpers,input:string[],current:()=>boolean,signal:AbortSignal){
  const {embedding,endpoint}=selection;
  const provider=embedding.split("/")[0];
  const headers=new Headers({"Content-Type":"application/json"});
  const auth=(await ctx.modelRegistry.getProviderAuth(provider))?.auth;
  const config=ctx.modelRegistry.getProvider(provider);
  if(!config||(auth?.baseUrl&&auth.baseUrl!==config.baseUrl))return;
  if(auth?.apiKey)headers.set("Authorization","Bearer "+auth.apiKey);
  for(const source of [config.headers,auth?.headers]){
    for(const [name,value] of Object.entries(source??{})){
      if(value===null)headers.delete(name);
      else headers.set(name,value);
    }
  }
  if(!current()||signal.aborted||!approvedEndpoint(ctx,selection))return;
  const response=await fetch(endpoint,{
    method:"POST",headers,redirect:"error",signal,
    body:JSON.stringify({model:embedding.slice(provider.length+1),input}),
  });
  if(!response.ok)return;
  return (await response.json() as {data:Row[]}).data;
}

// No persistent vector cache: only embed the bounded candidate set on a miss.
export async function vectors(ctx:ExtensionContext,selection:Helpers,input:string[],current:()=>boolean,adapters?:EmbeddingAdapters){
  const {embedding}=selection;
  if(!current()||!approvedEndpoint(ctx,selection,adapters))return;
  const signal=AbortSignal.timeout(3500);
  const provider=embedding.split("/")[0];
  const adapter=adapters?.get(provider);
  const model=embedding.slice(provider.length+1);
  const data=adapter
    ? (await adapter.embed(model,Object.freeze([...input]),signal))?.map(embedding=>({embedding} as Row))
    : await httpVectors(ctx,selection,input,current,signal);
  if(!current()||!approvedEndpoint(ctx,selection,adapters))return;
  if(signal.aborted||!Array.isArray(data)||data.length!==input.length)return;
  const batch:number[][]=[];
  let size=0;
  for(const [position,row] of data.entries()){
    const index=row.index===undefined?position:row.index;
    const v=row.embedding;
    if(!Number.isInteger(index)||index<0||index>=input.length||batch[index]||
       !Array.isArray(v)||!v.length||v.length>16384||(size&&size!==v.length)||!v.every(Number.isFinite))return;
    size=v.length;
    const norm=Math.sqrt(v.reduce((sum,n)=>sum+n*n,0));
    if(!Number.isFinite(norm)||!norm)return;
    batch[index]=v.map(n=>n/norm);
  }
  return batch;
}
