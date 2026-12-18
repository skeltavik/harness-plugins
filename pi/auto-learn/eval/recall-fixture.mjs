// Generated labels describe independent fixture projects. All examples and probes live
// in one index so a wrong neighbor can actually win. Only suffixes vary in training.
export function recallStressFixture(encode, groups = 8, suffixes = ["alpha","beta","gamma"]) {
  const topics = ["copper","cobalt","amber","indigo","violet","ochre","silver","jade"];
  const examples = [], probes = [];
  for (let i = 0; i < groups; i++) {
    const topic = i < topics.length ? topics[i] : topics[i % topics.length] + i;
    const root = topic+" pipeline"+i+" batch"+i+" schedule"+i;
    for (const suffix of suffixes) examples.push({ ...encode(root+" "+suffix), label:topic });
    for (const suffix of ["release","rollout","preview","restart"]) {
      probes.push([encode(root+" "+suffix),topic]);
      probes.push([encode("never "+root+" "+suffix),undefined]);
      probes.push([encode(topic+" pipeline"+i+" unrelated "+suffix),undefined]);
      probes.push([encode("unseen"+i+" remote unrelated "+suffix),undefined]);
    }
  }
  return { examples, probes };
}
