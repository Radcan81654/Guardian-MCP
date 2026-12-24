import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { Controller } from "../../src/supervisor/controller.js";
import { hash } from "../../src/domain/core.js";
import { report, revision, verify } from "../../src/domain/evidence.js";
import { fixture } from "../support.js";
import { Harness } from "../harness.js";

for (const issue of [
	"session drift",
	"snapshot",
	"QA bug",
	"wrong command",
	"sensitive report",
])
	test(`review regression: ${issue}`, (t) => {
		const { store, c, home, root, create } = fixture(t, true, true),
			host = new Harness(c, home);
		const ctl = new Controller(store, host);
		t.after(() => ctl.close());
		store.submit("create_workflow", create);
		ctl.tick();
		if (issue === "session drift") {
			host.observeOverride = () => ({
				state: "active",
				liveness: "live",
				session: "original",
			});
			ctl.tick();
			host.observeOverride = () => ({ state: "completed", session: "other" });
			ctl.tick();
			assert.equal(store.flow()?.reason, "SESSION_CONFLICT");
			return;
		}
		if (issue === "QA bug")
			writeFileSync(join(root, "math.cjs"), "module.exports=()=>5");
		for (let n = 0; n < 12; n++) ctl.tick();
		const f = store.flow();
		assert.ok(f);
		assert.equal(f.stage, "accepted");
		if (issue === "QA bug") {
			assert.deepEqual(
				f.reports.map((r) => r.verdict),
				["PASS", "FAIL", "PASS", "PASS"],
			);
			assert.equal(f.reports[1].exit, 1);
			return;
		}
		const [bad, review, qa] = f.reports;
		if (issue === "snapshot") {
			for (const r of f.reports)
				assert.equal(
					revision(join(home, `snapshot-${r.dispatch_id}`)),
					r.revision,
				);
			return;
		}
		if (issue === "sensitive report") {
			assert.equal(
				report.safeParse({ ...bad, summary: "Bearer TEST_ONLY" }).success,
				false,
			);
			return;
		}
		const { artifact: _, sha256: __, ...fields } = qa;
		const binding = { ...fields, command: ["node", "-e", "console.log('ok')"] },
			data = JSON.stringify({ binding, output: "ok" });
		writeFileSync(join(home, "evidence", "wrong.json"), data, { mode: 0o400 });
		assert.equal(
			verify(c, home, qa.revision, f.attempts, [
				review,
				{ ...binding, sha256: hash(data), artifact: "wrong.json" },
			]).verdict,
			"BLOCKED",
		);
	});
