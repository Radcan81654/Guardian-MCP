import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../support.js";
import { Harness } from "../harness.js";
import { Controller } from "../../src/supervisor/controller.js";
import { classify, retryLimit } from "../../src/domain/recovery.js";
import { execute } from "../../src/mcp/server.js";
import type { Observation } from "../../src/adapters/host.js";

for (const guard of ["starts", "totalRetries", "quota"] as const)
	test(`independent ${guard} breaker`, (t) => {
		const { c, home, store, create } = fixture(t, true, true);
		const host = new Harness(c, home),
			ctl = new Controller(store, host);
		t.after(() => ctl.close());
		store.submit("create_workflow", create);
		ctl.tick();
		const f = store.flow(),
			a = f?.attempts.at(-1);
		assert.ok(a && f);
		const o = host.observe(a);
		if (guard === "quota") o.fault = "quota";
		else if (guard === "starts") f.starts = c.budget.starts;
		else f.retries = c.budget.totalRetries;
		assert.equal(
			retryLimit(c, f, a, o, Date.now()),
			guard === "quota" ? "QUOTA_EXHAUSTED" : "BUDGET_EXHAUSTED",
		);
	});
test("uncertain worker is visible but not restarted; retryable transport faults need stop proof", (t) => {
	const { c, home, store, create } = fixture(t, true, true);
	const host = new Harness(c, home),
		ctl = new Controller(store, host);
	t.after(() => ctl.close());
	store.submit("create_workflow", create);
	ctl.tick();
	const a = store.flow()?.attempts[0];
	assert.ok(a);
	host.observeOverride = () => ({ state: "unknown", liveness: "unverifiable" });
	const status = execute(store, host, "get_worker_status", {
		scope: c.scope,
		dispatch_id: a.dispatch,
	});
	assert.equal(status.error, null);
	assert.match(JSON.stringify(status.data), /unverifiable/);
	const stalled = execute(store, host, "detect_stalled_tasks", {
		scope: c.scope,
	});
	assert.match(JSON.stringify(stalled.data), /reconcile/);
	assert.equal(host.launches.length, 1);
	for (const fault of [
		"502",
		"503",
		"529",
		"disconnect",
		"timeout",
		"exit",
	] as const) {
		const result: Observation = {
			...host.observe(a),
			state: "failed",
			fault,
			retriesEnded: true,
			effects: "none",
		};
		assert.equal(classify(result), "UNKNOWN");
		assert.equal(
			classify({ ...result, liveness: "exited" }),
			"FAILED_CONFIRMED",
		);
	}
});
test("safety refusal wins over concurrent wait and approval", (t) => {
	const { c, home, store, create } = fixture(t, true, true);
	const host = new Harness(c, home),
		ctl = new Controller(store, host);
	t.after(() => ctl.close());
	store.submit("create_workflow", create);
	ctl.tick();
	host.observeOverride = () => ({ state: "waiting", fault: "safety" });
	ctl.tick();
	assert.equal(store.flow()?.reason, "POLICY_BLOCKED");
});
