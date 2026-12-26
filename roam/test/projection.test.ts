import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import type { ConversationId, EntryRecord, HookApi, Cursor } from "@earendil-works/pi-roam/v1/worker";
import { projection, type Point, type Checkpoints } from "../shared/projection.ts";

test("checkpoint replay equals full replay, bounded on restart and independent on a fork", async()=>{
  const id=1 as ConversationId;
  let total=10000, calls=0, writes=0, crash=false;
  const docs=new Map<number,Point<number>>();
  const points:Checkpoints<number>={
    load:async id=>docs.get(id),
    save:async (id,row)=>{ if(crash)throw Error("disk"); docs.set(id,row); writes++; },
  };
  const make=()=>projection({initial:()=>0,decode:e=>e.id as number,stop:()=>false,important:()=>false,
    reduce:(n:number)=>n+1,points,operation:"goal.history"});
  const source=(conversationId:ConversationId):Pick<HookApi,"entries">=>({
    entries:async ({minEntryId=1},n,at)=>{
      calls++;
      const top=at?Number(at.top):total;
      const items=Array.from({length:Math.min(n,top-minEntryId+1)},(_,i)=>({id:top-i,conversationId} as EntryRecord));
      return {items,...(top-n>=minEntryId?{next:{top:top-n} as Cursor}:{})};
    }
  });
  const check=async (expected:number,conv=id)=>{
    calls=0;
    assert.equal(await make()(conv,source(conv),0,ctx),total);
    assert.equal(calls,expected);
  };
  await check(313); await check(1); assert.equal(writes,1);
  total+=32; await check(2); total++; await check(2);
  total+=128; crash=true; await check(6);
  crash=false; await check(6); await check(1);
  total+=10000; await check(313); await check(1);
  await check(Math.ceil(total/32),2 as ConversationId);
  docs.set(id,{last:999999 as Point<number>["last"],value:-1,through:0});
  await check(1+Math.ceil(total/32));
  assert.equal(await make()(id,source(id),9,ctx),total);
});
