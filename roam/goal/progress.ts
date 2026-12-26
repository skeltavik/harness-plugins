import { createHash } from "node:crypto";
export type Guard = "off" | "warn" | "pause";
export type Progress = {
  reply?: string; repeats?: number; quiet?: number;
  call?: string; error?: string; failures?: number;
};
export type Signal = {kind:"reply"; key:string} | {kind:"call"; key?:string} |
  {kind:"result"; error?:string; changed:boolean};

// Compare only bounded signatures. No text, tool arguments or output in the projection.
export function signature(text:string) {
  // A single ASCII space is already canonical. Avoid rebuilding long tool
  // arguments word by word, while keeping existing checkpoint keys stable.
  const normalized = text.replace(/\s{2,}|[^\S ]/gu, " ").trim();
  return createHash("sha256").update(normalized).digest("hex").slice(0,32);
}

export function observe(p:Progress, signal:Signal):Progress {
  switch (signal.kind) {
    case "call": return {...p,call:signal.key};
    case "reply": return {...p,reply:signal.key,repeats:p.reply===signal.key?(p.repeats??0)+1:1,quiet:(p.quiet??0)+1};
    case "result": {
      if (signal.error && p.call) {
        const error=p.call+signal.error;
        return {...p,error,failures:p.error===error?(p.failures??0)+1:1,call:undefined};
      }
      return signal.changed ? {} : {...p,call:undefined};
    }
  }
}

export function warning(p:Progress) {
  if ((p.failures??0)>=3) return {reason:"failures" as const, pause:p.failures!>=5};
  if ((p.repeats??0)>=2) return {reason:"repetition" as const, pause:p.repeats!>=3};
  if ((p.quiet??0)>=6) return {reason:"no-result" as const, pause:false};
}
