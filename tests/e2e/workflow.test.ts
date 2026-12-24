import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "../support.js";
import { Harness } from "../harness.js";
import { verify, revision } from "../../src/domain/evidence.js";
import { finish, plan } from "../../src/application/workflow.js";
import { bindRoute } from "../../src/adapters/profiles/routes.js";
import type { Attempt } from "../../src/domain/core.js";

test("defective repo → independent failing check → repair → new review → real QA subprocess", (t) => {
	const { c, home, root, create, store } = fixture(t);
	const host = new Harness(c, home);
	store.submit("create_workflow", create);
	const f = store.flow();
	assert.ok(f);
	for (let i = 0; i < 5; i++) {
		const l = plan(c, f);
		const a: Attempt = {
			...host.start(l),
			requested: l.profile,
			started: Date.now(),
			stage: l.stage,
			session: null,
			actual: null,
			checkpoint: l.checkpoint,
			retries: 0,
		};
		f.attempts.push(a);
		f.stage = l.stage;
		const o = host.observe(a);
		bindRoute(a, o.session, o.actual, f.attempts);
		finish(c, home, f, a, o, Date.now());
		store.tx(() => store.save(f));
	}
	assert.equal(f.stage, "accepted");
	assert.equal(f.repairs, 1);
	const [bad, review, qa] = f.reports;
	assert.deepEqual(
		f.reports.map((r) => r.verdict),
		["FAIL", "PASS", "PASS"],
	);
	assert.equal(bad.defects[0].actual, "-1");
	assert.notEqual(bad.revision, qa.revision);
	assert.equal(qa.revision, revision(root));
	assert.equal(qa.exit, 0);
	const check = (reports: typeof f.reports) =>
		verify(c, home, qa.revision, f.attempts, reports);
	assert.equal(check([review, qa]).verdict, "PASS");
	assert.equal(check([bad, qa]).verdict, "BLOCKED");
	assert.deepEqual(check([review]).missing, ["spec"]);
	assert.deepEqual(check([review, qa, qa]).conflicts, ["spec"]);
	for (const change of [
		{ session: "s1" },
		{
			platform:
				process.platform === "win32" ? ("darwin" as const) : ("win32" as const),
		},
		{ task_id: "other" },
		{ exit: 1 },
		{ artifact: "../x" },
		{ kind: "review" as const },
	])
		assert.equal(check([review, { ...qa, ...change }]).verdict, "BLOCKED");
	const p = join(home, "evidence", qa.artifact);
	chmodSync(p, 0o600);
	writeFileSync(p, "{}");
	chmodSync(p, 0o400);
	assert.deepEqual(check([review, qa]).conflicts, ["spec"]);
	t.diagnostic(
		JSON.stringify({
			revision: qa.revision,
			command: qa.command,
			exit: qa.exit,
			artifact: qa.sha256,
			platform: qa.platform,
			source: host.source,
		}),
	);
});
