import test from "node:test";
import assert from "node:assert/strict";
import { catalog, bindRoute } from "../../src/adapters/profiles/routes.js";
import { attempt, fixture } from "../support.js";

test("DSH tuple and OMP opaque selectors require one exact default; route independence", (t) => {
	const { c } = fixture(t);
	for (const profile of [c.profiles.development, c.profiles.review]) {
		const model = profile.model,
			agent = profile.agent;
		const configured = { ...profile, provider: "provider" };
		const row = {
			id:
				agent === "dsh"
					? JSON.stringify(["provider", model])
					: `provider/${model}`,
			isDefault: true,
		};
		const data = { agent, listingNamesConfiguredModel: true, models: [row] };
		assert.equal(catalog(data, configured), "configured_match");
		assert.equal(
			catalog(data, { ...configured, model: "other" }),
			"configured_mismatch",
		);
		assert.equal(
			catalog({ ...data, models: [row, row] }, configured),
			"MODEL_UNVERIFIED",
		);
		assert.equal(catalog(data, profile), "MODEL_UNVERIFIED");
	}
	const a = attempt(c);
	assert.throws(() => bindRoute(a, "s1", null, [a]), /MODEL_UNVERIFIED/);
	assert.throws(
		() => bindRoute(a, "s1", a.actual, [a, { ...a, dispatch: "other" }]),
		/SESSION_CONFLICT/,
	);
});
