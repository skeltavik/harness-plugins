// These cutoffs affect optional recall helpers, never proposal screening or
// permission to use a model. Support remains the floor for unconfirmed examples.
export const defaults = Object.freeze({
  similarity: 0.45,
  answer: 0.90,
  alternative: 0.50,
  correction: 0.90,
  support: 3,
});

export function validateThresholds(values) {
  const {similarity, answer, alternative, correction, support} = values;
  if (![similarity,answer,alternative,correction].every(x=>Number.isFinite(x) && x>=0 && x<=1)
      || answer<=0.5 || correction<=0.5 || alternative<=0 || alternative>=answer
      || !Number.isInteger(support) || support<3 || support>256) {
    throw Error("Invalid recall thresholds");
  }
  return {similarity, answer, alternative, correction, support};
}

export function changeThreshold(current, args) {
  if (args.length===1 && args[0]==="reset") return defaults;
  const [name, raw] = args;
  if (args.length!==2 || !Object.hasOwn(defaults,name) || !/^(?:\d+\.?\d*|\.\d+)$/.test(raw))
    throw Error("Expected threshold name and decimal value");
  return validateThresholds({...current,[name]:Number(raw)});
}
