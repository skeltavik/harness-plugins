import type { Context } from "@earendil-works/pi-roam/v1";
import { defineDoc, type ConversationId, type Cursor, type EntryId, type EntryRecord, type HookApi } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { span, type Sink } from "./metrics.ts";

type Source = Pick<HookApi,"entries">;
export type Point<T> = {last:EntryId; value:T; through:number};
export interface Checkpoints<T> {
  load(id:ConversationId, ctx:Context): Promise<Point<T> | undefined>;
  save(id:ConversationId, point:Point<T>, ctx:Context): Promise<void>;
}

// Only disposable derived data. No document is inherited on a history fork.
// A stale reader racing a UI refresh cannot overwrite a newer projection.
export function durablePoints<T>(kind:string, open:()=>OpenHarness|undefined,
  pack:(value:T)=>unknown, unpack:(raw:unknown, id:ConversationId, ctx:Context)=>Promise<T|undefined>) {
  const doc = defineDoc<{cursor:number;through:number;data:string}>({
    kind,version:1,scope:"conversation",history:"latest",fork:"initial",
    initial:()=>({cursor:0,through:0,data:""}),checkpointWhen:()=>true,
  });
  const points: Checkpoints<T> = {
    async load(id,ctx) {
      const row = await open()?.durable.snapshot(doc,id,ctx);
      if (!row || !Number.isSafeInteger(row.cursor) || row.cursor<=0) return;
      const value = await unpack(JSON.parse(row.data),id,ctx);
      if (value !== undefined) return {last:row.cursor as EntryId,value,through:row.through};
    },
    async save(id,point,ctx) {
      const data = JSON.stringify(pack(point.value));
      if (!data || data.length>65536) return;
      await open()?.durable.commit(async tx=>{
        const row=await tx.doc(doc,id);
        if (row.cursor>=point.last) return;
        row.cursor=point.last;
        row.through=point.through;
        row.data=data;
      },ctx);
    },
  };
  return points;
}

export function projection<T,E>(options:{
  initial:()=>T; decode:(row:EntryRecord,through:number,newestPage:boolean)=>E|undefined;
  stop:(event:E)=>boolean; important:(event:E)=>boolean; reduce:(state:T,event:E)=>T;
  points?:Checkpoints<T>; sink?:Sink; operation:"goal.history"|"compact.history";
}) {
  let cache: (Point<T> & {id:ConversationId; pending:number}) | undefined;
  return async (id:ConversationId, source:Source, through:number, ctx:Context):Promise<T> => {
    const end=span(options.sink,options.operation);
    let pages=0, failed=false;
    const points=process.env.HARNESS_CHECKPOINTS==="off" ? undefined : options.points;
    const warm=cache?.id===id && cache.through===through ? cache : undefined;
    let old:Point<T>|undefined=warm;
    try {
      ctx.abortSignal?.throwIfAborted();
      if (!old && points) {
        try {
          const saved=await points.load(id,ctx);
          if (saved?.through===through) old=saved;
        } catch { ctx.abortSignal?.throwIfAborted(); failed=true; }
      }
      // A saved cursor is useful only if we actually reach it or a newer
      // independent stopping event. Retry once without bounds if it disappeared.
      for (;;) {
        let cursor:Cursor|undefined, last:EntryId|undefined, count=0;
        let base=options.initial(), anchored=!old, important=false;
        const events:E[]=[];
        scan: do {
          ctx.abortSignal?.throwIfAborted();
          pages++;
          const page=await source.entries({order:"descending",...(old?{minEntryId:old.last}:{}),
            ...(last?{maxEntryId:last}:{})},32,cursor,ctx);
          for (const row of page.items) {
            if (row.conversationId!==id) break scan;
            last??=row.id;
            if (row.id===old?.last) { base=old.value; anchored=true; break scan; }
            count++;
            // Only the newest page may defer expensive decoding until reduction.
            // Older pages must be reduced to small events during a cold scan.
            const event=options.decode(row,through,pages===1);
            if (event===undefined) continue;
            events.push(event);
            important ||= options.important(event);
            if (options.stop(event)) { anchored=true; break scan; }
          }
          cursor=page.next;
        } while (cursor);
        if (!anchored) { old=undefined; failed=true; continue; }
        const value=events.reverse().reduce(options.reduce,base);
        if (last!==undefined && (!cache || cache.id!==id || last>=cache.last || failed)) {
          const next={id,last,value,through,pending:count+(warm?.pending??0)};
          if (points && count && (!old || important || next.pending>=128)) {
            try { await points.save(id,next,ctx); next.pending=0; } catch { ctx.abortSignal?.throwIfAborted(); failed=true; }
          }
          if (!cache || cache.id!==id || last>=cache.last) cache=next;
        }
        ctx.abortSignal?.throwIfAborted();
        end(failed?"fallback":"ok",pages);
        return value;
      }
    } catch (e) {
      end(ctx.abortSignal?.aborted?"cancelled":"failed",pages);
      throw e;
    }
  };
}
