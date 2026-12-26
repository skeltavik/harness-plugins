import assert from "node:assert/strict";
import { it } from "node:test";
import { calculate, compile, inputs } from "../language.ts";

const demo = 'Slider($n,"People",1,12,1,4)\nNumber($total,"Total",0,200,0.01,80)\nMetric("Share",$total / $n,"EUR")';
it("updates expressions from bounded inputs", () => {
	const p = compile(demo);
	const metric = p.blocks.at(-1)!;
	assert.ok(metric.kind === "Metric");
	assert.equal(calculate(metric.value, p.defaults), 20);
	assert.equal(calculate(metric.value, inputs(p, '{"$n":5}')), 16);
	for (const value of ['{"$n":0}', '{"$n":4.5}', '{"$other":0}', '{"$n":"3"}', '{"__proto__":42}'])
		assert.throws(() => inputs(p, value));
});
it("handles comparison, compounding and zero divisors", () => {
	const p = compile('Check($on,"On",1)\nMetric("Value",$on ? Pow(2, 3) : 1 / 0)');
	const b = p.blocks[1]!;
	assert.ok(b.kind === "Metric");
	assert.equal(calculate(b.value, p.defaults), 8);
	assert.ok(!Number.isFinite(calculate(b.value, { $on: 0 })));
});
it("rejects malformed or unsupported programs and inputs", () => {
	for (const bad of [
		'HtmlView("hi")',
		'Metric("a",$unknown)',
		'Metric("a",Query(2))',
		'Text("x") Run()',
		'Table(["A"],[[1,2]])',
		'Slider($n,"n",0,5,0,1)',
		'Line("x",["A"],[1])',
		'Map([["x",91,4]])',
		'Text("truncated"',
		'Text("hi")\n'.repeat(49),
		`Metric("a",${"(".repeat(40)}2${")".repeat(41)}`,
		`${demo}\n${demo}`,
	])
		assert.throws(() => compile(bad), bad);
});
it("accepts every supported block in a single answer", () => {
	const p = compile(
		demo +
			'\nHeading("Heading")\nText("hello")\nCheck($c,"x",0)\nSelect($s,"y",["ABC","DEF"],0)\nBars("Test",["A"],[$s])\nLine("t",["a","b"],[$s,2])\nTable(["Name","Value"],[["n",$n]])\nFlow(["A","B"])\nMap([["Brussels",50.85,4.35]])',
	);
	assert.equal(p.blocks.length, 12);
});
it("handles reserved OpenUI math names without rewriting labels", () => {
	const p = compile('Metric("Min",Min(Max(2,3),Round(Abs(-2.2))))');
	const b = p.blocks[0]!;
	assert.ok(b.kind === "Metric");
	assert.equal(b.label, "Min");
	assert.equal(calculate(b.value, p.defaults), 2);
});
