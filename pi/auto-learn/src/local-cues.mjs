import { createHmac } from "node:crypto";
import { eligibleQuestion } from "./compare.mjs";

// A low-priority search hint from an approved exchange. The question and
// correction must contribute different evidence. No dictionary of answers,
// translations, project terms or provider requests is involved.
const segmenter=new Intl.Segmenter("und",{granularity:"word"});
const singleHan=/^\p{Script=Han}$/u;
const east=/[\p{Script=Han}\p{Script=Katakana}]/u;
const letter=/^[\p{L}\p{M}]+$/u;
const fold=s=>s.normalize("NFKC").toLowerCase();
const framing=new Set(("where which whose would could should please about there these those another actually through "+
  "waarheen wanneer welke waarom moeten eigenlijk allemaal nieuwe "+
  "quién quiénes cuándo dónde cómo").split(" "));

// Keep a conservative exclusion list for common scope changes. Unsupported
// wording can still be ambiguous, so even a hit is only a search result.
function eligibleCue(text,question){
  if(!eligibleQuestion(text))return false;
  const s=fold(text.trim());
  if(question&&(!/[?؟]$/u.test(s)||/[?؟]/u.test(s.slice(0,-1))))return false;
  return !/["`“”‘’«»「」『』]|\b(?:never|not|except|unless|instead|only|once|temporary|temporarily|if|without|rather|translate|repeat|niet|nooit|alleen|eenmalig|tenzij|tijdelijk|behalve|als|vertaal|solo|excepto|nunca|temporalmente|sin|si|sólo)\b|今回|だけ|例外|一時|以外|ない|翻訳/iu.test(s);
}

// A single link is only for a standalone standing lookup. These exclusions
// supplement the semantic scope and assumption checks, never prove a match.
export function standingLookup(text,question=true){
  if(typeof text!=="string")return false;
  const normalized=fold(text).replace(/(?<=\p{L})’(?=\p{L})/gu,"'");
  return eligibleCue(normalized,question)&&
    !/\b(?:today|tonight|tomorrow|just this|this time|except|unless|never|don't|isn't|doesn't|can't|vandaag|morgen|deze keer|geen|zonder|hoy|mañana|esta vez|demain|sauf|pas|nicht|kein|nur|heute)\b|aujourd'hui|\bno\s+/iu.test(normalized);
}

function words(text){
  const result=[];
  let end=-1;
  for(const {segment,index,isWordLike} of segmenter.segment(text.normalize("NFKC"))){
    if(!isWordLike)continue;
    // Keep consecutive single-character ideographs together. A shared
    // character inside two different names is insufficient evidence.
    if(index===end&&singleHan.test(segment)&&/^\p{Script=Han}+$/u.test(result.at(-1)))
      result[result.length-1]+=segment;
    else result.push(segment);
    end=index+segment.length;
  }
  return result;
}

function digest(key,scope,term){
  return createHmac("sha256",key).update("local-cue:v1\0").update(scope).update("\0").update(term).digest("hex").slice(0,32);
}

function forms(word){
  const terms=[fold(word)];
  // Only a whole lookup token can match the head of a longer compound.
  // Never stem names, IDs or both sides of the comparison.
  if(/^[a-z]{10,24}$/.test(word)){
    for(let i=5;i<=word.length-5;i++)terms.push(word.slice(0,i));
  }
  return terms;
}

export function approvedCues(question,correction,fact,key,scope){
  if(!eligibleCue(question,true)||!eligibleCue(correction,false))return;
  const source=words(question),reply=words(correction),value=new Set(words(fact).map(fold));
  if(source.length>48||reply.length>48)return;
  const terms=source.filter(word=>letter.test(word)&&!framing.has(fold(word))&&
    (east.test(word)||word.length>=5));
  const names=terms.filter(word=>/^\p{Lu}/u.test(word));
  const subjects=names.length?names:terms;
  const exclude=new Set([...value,...source.map(fold)]);
  // Prefer words near the actual reviewed value. Do not retain the fact
  // itself, an incidental preamble or an entire correction fingerprint.
  const markers=reply.map((word,i)=>value.has(fold(word))?i:-1).filter(i=>i>=0);
  const cues=reply.filter((word,i)=>letter.test(word)&&!exclude.has(fold(word))&&!framing.has(fold(word))&&
    (word.length>=6||(east.test(word)&&word.length>=2))&&markers.some(j=>Math.abs(i-j)<=3));
  if(!subjects.length||!cues.length)return;
  const encode=word=>forms(word).map(term=>digest(key,scope,term));
  const distinct=words=>[...new Map(words.map(word=>[fold(word),word])).values()];
  return {subjects:distinct(subjects).slice(0,6).map(encode),cues:distinct(cues).slice(0,4).map(encode)};
}

export function cueMatch(query,key,scope,rows,support){
  if(rows.length<support||!eligibleCue(query,true))return;
  const input=words(query);
  if(input.length>48)return;
  const tokens=new Set(input.map(word=>digest(key,scope,fold(word))));
  const groups=new Map();
  for(const {label,data} of rows){
    const {subjects,cues}=JSON.parse(data);
    for(const cue of cues){
      const property=cue.find(term=>tokens.has(term));
      if(!property)continue;
      const group=groups.get(cue[0])??new Map();
      // One signature contributes at most one vote per subject.
      for(const [rank,subject] of subjects.entries()){
        if(subject.includes(property))continue;
        const item=group.get(subject[0])??{subject,labels:[],rank:0};
        item.labels.push(label);
        item.rank+=rank;
        group.set(subject[0],item);
      }
      groups.set(cue[0],group);
    }
  }
  const winners=new Set();
  for(const group of groups.values()){
    for(const {subject,labels,rank} of group.values()){
      if(!subject.some(term=>tokens.has(term)))continue;
      if(new Set(labels).size!==1||["none","disputed"].includes(labels[0]))return;
      if(labels.length<support)return;
      // Prefer an earlier equally well supported subject for the same
      // answer. A generic trailing noun cannot stand in for a missing name.
      const prior=[...group.values()].some(other=>other.rank<rank&&
        other.labels.filter(label=>label===labels[0]).length>=labels.length);
      if(!prior)winners.add(labels[0]);
    }
  }
  if(winners.size===1)return [...winners][0];
}
