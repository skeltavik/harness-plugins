import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { Panel } from "../contract.ts";
import { intelligentUiPlugin } from "../plugin.ts";
import server from "../server.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const input = { title: "Costs", source: 'Slider($n,"People",1,10,1,4)\nMetric("Each",120 / $n)', values: "{}" };
let k: KindServer<typeof Panel>;
beforeEach(async () => {
	k = await kindServer({ name: intelligentUiPlugin.name, root, server }, Panel, context);
});
afterEach(() => k.close());
it("stores a validated update, rejects stale writes and refuses unknown controls", async () => {
	const person = await k.person("Ann");
	const id = await k.thingIn(k.pi, "Costs", input);
	await k.role(k.pi, id, { kind: "person", person: person.person }, "participant");
	await k.holding(person, k.pi, id, async (ref, ctx) => {
		const content = { ...input, values: '{"$n":5}' };
		await ref.save!({ base: 1, content }, ctx);
		await until(ref.history!, (v) => v.length === 2, within("second revision", ctx));
		assert.equal((await ref.current!({}, ctx)).content.values, content.values);
		await assert.rejects(ref.save!({ base: 1, content }, ctx));
		await assert.rejects(ref.save!({ base: 2, content: { ...input, source: 'Script("bad")' } }, ctx));
		await assert.rejects(ref.save!({ base: 2, content: { ...input, values: '{"$other":0}' } }, ctx));
		assert.equal((await ref.current!({}, ctx)).rev, 2);
	});
});
it("readers cannot change shared inputs", async () => {
	const person = await k.person("Sam");
	const id = await k.thingIn(k.pi, "Costs", input);
	await k.role(k.pi, id, { kind: "person", person: person.person }, "viewer");
	await k.holding(person, k.pi, id, async (ref, ctx) => {
		assert.equal(ref.save, undefined);
		assert.equal((await ref.current!({}, ctx)).rev, 1);
	});
});
