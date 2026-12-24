import test from "node:test";
import assert from "node:assert/strict";
import { attempt, fixture, prompt } from "../support.js";
import { decode, invoke, json } from "../../src/adapters/orca/command.js";
import { decisionOption, parseWorker } from "../../src/adapters/orca/index.js";

test("Orca observations: missing wait is not negative; never promote projection model", (t) => {
	const { c } = fixture(t),
		a = attempt(c);
	const data = {
		dispatch: {
			id: "d1",
			taskId: "t1",
			runId: c.scope.run_id,
			status: "active",
		},
		worker: {
			dispatchId: "d1",
			worktreeId: c.scope.workspace_id,
			state: "ready",
		},
		projection: {
			provider: { model: "opus" },
			host: { id: "local" },
			liveness: { verdict: "live" },
			stage: { activity: "working" },
		},
	};
	const parse = (fields: object) => parseWorker({ ...data, ...fields }, c, a);
	assert.equal(parse({}).state, "unknown");
	assert.equal(parse({ observation: { agentWait: null } }).state, "active");
	assert.equal(
		parse({ observation: { agentWait: { source: "hook" } } }).state,
		"waiting",
	);
	assert.equal(parse({}).actual, null);
	assert.throws(
		() => parse({ dispatch: { ...data.dispatch, id: "d2" } }),
		/STALE_DISPATCH/,
	);
	assert.throws(
		() => parse({ dispatch: { ...data.dispatch, runId: "other" } }),
		/OUT_OF_SCOPE/,
	);
	assert.throws(() => parse({ worker: {} }));
});
test("CLI handles CRLF, BOM, invalid UTF-8, nonzero, bounds and timeout", (t) => {
	const { c } = fixture(t);
	assert.equal(decode(Buffer.from("\ufeff中文\r\n")), "中文");
	assert.throws(() => decode(Buffer.from([0xff])), /SCHEMA_MISMATCH/);
	assert.throws(() => invoke(c, ["-e", "process.exit(2)"]), /UNCONFIRMED/);
	assert.throws(
		() => invoke(c, ["-e", 'process.stdout.write("x".repeat(2000000))']),
		/TRUNCATED/,
	);
	// Exercise the OS child process deadline, not a JS clock.
	assert.throws(
		() => invoke(c, ["-e", "setTimeout(()=>{},2000)"], undefined, 50),
		/TIMEOUT/,
	);
	assert.throws(() => json(c, ["-e", 'console.log("{}")', "--"]));
});
test("native receipt subset rejects conflicting, standing and mismatched options", (t) => {
	const { c } = fixture(t);
	const p = prompt(c);
	for (const decision of ["ALLOW_ONCE", "DENY"] as const) {
		const row = {
			approvalId: p.id,
			[decision === "ALLOW_ONCE" ? "allowed" : "denied"]: p.once[decision],
		};
		assert.equal(decisionOption(row, p, decision), p.once[decision]);
		for (const bad of [
			{ ...row, approvalId: "stale" },
			{ ...row, allowed: "always" },
			{ ...row, denied: "always" },
			{},
		])
			assert.throws(() => decisionOption(bad, p, decision));
	}
});
