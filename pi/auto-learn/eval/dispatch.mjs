import { makePlan } from "../src/patch.mjs";
import { snapshot } from "../src/replay.mjs";

const name="dispatch";
const initial=makePlan(name,{action:"create",description:"Routes",body:
  "Blue parcels and indigo boxes use paper.\n\nRed parcels and ruby boxes use paper.\n\nGreen parcels and jade boxes use glass."},new Map());
const files=new Map([["SKILL.md",initial.files[0].after]]);
const base=snapshot(name,files);
function change(oldText,newText){
  return makePlan(name,{action:"update",ops:[{op:"replace_block",file:"SKILL.md",oldText,newText}]},files);
}
const blue=change("indigo boxes use paper","indigo boxes use wood");
const red=change("ruby boxes use paper","ruby boxes use steel");
const task=(input,expected)=>({family:input.split(" ").at(-1),input,expected});
const suite={
  search:[task("blue parcels","wood"),task("red parcels","steel"),task("green parcels","glass"),task("white parcels",null)],
  holdout:[task("indigo boxes","wood"),task("ruby boxes","steel"),task("jade boxes","glass"),task("clear boxes",null)],
};

export { name, initial, files, base, change, blue, red, task, suite };
