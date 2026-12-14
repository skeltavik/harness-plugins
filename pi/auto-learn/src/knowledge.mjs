// Detect only explicit single-valued claims. Preserve value case (paths and
// identifiers can be case-sensitive). Free prose still needs human review.
const normalize = text => text.normalize("NFC").trim().replace(/\s+/gu," ").replace(/[.]$/u,"");
function claim(text) {
  const match = /^(.{1,160}?)(?:\s*[:=]\s*|\s+(?:is|equals|uses|gebruikt|bedraagt)\s+)(.+)$/iu.exec(text);
  if (!match || /^(?:https?|file)$/iu.test(match[1])) return;
  return {key:match[1].trim().toLowerCase(), value:match[2].trim()};
}

export function relation(left, right) {
  const a=normalize(left), b=normalize(right);
  if(a===b)return "duplicate";
  const x=claim(a), y=claim(b);
  if(x && y && x.key===y.key)return x.value===y.value?"duplicate":"conflict";
  return "unrelated";
}

// An audit is read-only. Report identifiers, keeping the actual values in
// the ordinary project fact viewer.
export function conflictingFacts(rows) {
  const groups=new Map();
  for(const {id,content} of rows){
    const part=claim(normalize(content));
    if(!part)continue;
    const values=groups.get(part.key)??new Map();
    const ids=values.get(part.value)??[];
    ids.push(id);
    values.set(part.value,ids);
    groups.set(part.key,values);
  }
  return [...groups.values()].filter(values=>values.size>1).map(values=>[...values.values()].flat());
}
