import test from "node:test";
import assert from "node:assert/strict";
import { fixture, attempt, prompt } from "../support.js";
import { evaluate, advance, digest, inputs } from "../../src/domain/core.js";

test("exact pending git status only; host or model text cannot grant authority", (t) => {
	const { c } = fixture(t);
	const p = prompt(c),
		a = attempt(c);
	const decide = (changes: Partial<typeof p>) =>
		evaluate(c, a, { ...p, ...changes }, 100);
	assert.equal(decide({}), "ASK_OWNER");
	c.policy = { mode: "execute", until: 300, gitStatus: "allow" };
	assert.equal(decide({}), "ALLOW_ONCE");
	for (const change of [
		{ argv: ["git", "status", ";", "deploy"] },
		{ argv: ["git", "-c", "x", "status"] },
		{ cwd: "/" },
		{ hostAllows: false },
		{ session: "other" },
		{ structured: false },
		{ interactiveOnly: true },
	])
		assert.equal(decide(change), "ASK_OWNER");
	for (const change of [
		{ expires: 100 },
		{ pending: false },
		{ dispatch: "old" },
	])
		assert.equal(decide(change), "IGNORE");
	c.policy.gitStatus = "deny";
	assert.equal(decide({}), "DENY");
});
test("repair limit never advances to QA; infrastructure is not a defect", () => {
	assert.equal(advance("reviewing", "PASS", 0, 2), "testing");
	assert.equal(advance("testing", "PASS", 0, 2), "accepted");
	assert.equal(advance("testing", "FAIL", 1, 2), "repairing");
	assert.equal(advance("reviewing", "FAIL", 2, 2), "blocked");
	assert.equal(advance("testing", "BLOCKED", 0, 2), "blocked");
});
test("create replay returns same intent after reopening; reject parameter changes and scope spoof", (t) => {
	const { c, store, reopen, create } = fixture(t);
	const i = store.submit("create_workflow", create);
	const db = reopen();
	assert.deepEqual(db.submit("create_workflow", create), i);
	assert.throws(
		() => db.submit("create_workflow", { ...create, objective: "other" }),
		/REQUEST_CONFLICT/,
	);
	assert.throws(
		() =>
			db.submit("control_workflow", {
				scope: { ...c.scope, repo_id: "other" },
				request_id: "b",
				action: "pause",
			}),
		/OUT_OF_SCOPE/,
	);
	assert.throws(() =>
		inputs.create_workflow.parse({ ...create, is_owner: true }),
	);
	assert.equal(
		db.audit().some((e) => JSON.stringify(e).includes(create.objective)),
		false,
	);
	assert.equal(digest({ a: 1, b: 2 }), digest({ b: 2, a: 1 }));
});
