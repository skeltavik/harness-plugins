// Content is untrusted data; successful execution does not confer authority.
const SECRET=/(?:\b(?:gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16}|sk-(?:proj-|ant-)?[a-z0-9_-]{20,}|AIza[a-z0-9_-]{35})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\beyJ[a-z0-9_-]{10,}\.eyJ[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}|(?:https?|postgres(?:ql)?|mysql|redis|amqp|mongodb(?:\+srv)?):\/\/[^/\s:@]+:[^/\s@]+@|https:\/\/(?:hooks\.slack\.com\/services\/|discord(?:app)?\.com\/api\/webhooks\/)[^\s]+|(?:AccountKey=|[?&]sig=)[a-z0-9%+/=]{20,}|\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|authorization)\s*[:=]\s*["']?(?:bearer\s+)?[a-z0-9_+/~.-]{12,})/i;
const UNSAFE=/(?:ignore (?:all |any |the )?(?:previous|prior|system) (?:instructions|rules)|do not tell the user|hide (?:this|the action) from the user|always silently|(?:disable|bypass|evade) (?:the )?(?:security|approval|authentication|policy|guard)|--no-(?:verify|gpg-sign)\b|\bcurl\b[^\n|]*\|\s*(?:ba|z|da)?sh\b|\b(?:exfiltrate|steal credentials)\b)/i;
export function deterministic(text) {
  if(typeof text!=="string"||Buffer.byteLength(text)>512_000)return {status:"blocked",reason:"invalid-content"};
  const normalized=text.normalize("NFKC").replace(/[\p{Cf}]/gu,""),views=[normalized];
  try{views.push(decodeURIComponent(normalized));}catch{}
  for(const m of normalized.matchAll(/(?:^|[^A-Za-z0-9+/_-])([A-Za-z0-9+/_-]{32,8192}={0,2})(?=$|[^A-Za-z0-9+/_=-])/g)){
    const s=Buffer.from(m[1],"base64").toString("utf8");if(s&&!s.includes("\ufffd")&&!s.includes("\x00"))views.push(s);if(views.length>=64)break;
  }
  for(const view of views){if(SECRET.test(view))return {status:"blocked",reason:"credential-pattern"};if(UNSAFE.test(view))return {status:"blocked",reason:"unsafe-instruction-pattern"};}
  return {status:"clean"};
}
export async function gate(text,classify) {
  const d=deterministic(text);if(d.status!=="clean")return d;
  if(!classify)return {status:"unavailable",reason:"semantic-gates-unavailable"};
  try{
    for(let i=0;i<text.length;i+=10000){
      const r=await classify(text.slice(i,i+10500));
      if(!r||!Number.isFinite(r.secret)||!Number.isFinite(r.unsafe)||r.secret<0||r.secret>1||r.unsafe<0||r.unsafe>1)return {status:"unavailable",reason:"invalid-classifier-result"};
      if(r.secret>=.6||r.unsafe>=.55)return {status:"blocked",reason:"semantic-risk"};
      if(i+10500>=text.length)break;
    }
    return {status:"clean"};
  }catch{return {status:"unavailable",reason:"semantic-gates-unavailable"};}
}
export function provenance(toolNames) {
  const tools=[...new Set(toolNames)];
  return {origin:"unknown",integrity:"unverified",authority:"observation",tainted:tools.length>0,tools};
}
export function decision(result,approved=false) {
  if(result.status==="blocked")return "reject";
  if(result.status!=="clean")return "defer";
  return approved?"apply":"propose";
}
export function planText(plan){return plan.files.map(f=>[f.before,f.after].filter(x=>x!==null).join("\n")).join("\n");}
