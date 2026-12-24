import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "../../src/storage/config.js";
import { Store } from "../../src/storage/store.js";
import { revision } from "../../src/domain/evidence.js";
import { fixture } from "../support.js";
import { execute } from "../../src/mcp/server.js";
import { Orca } from "../../src/adapters/orca/index.js";

test("canonical roots, links, ACLs, policy digest, command and option injection", (t) => {
	const { c, home, root, save, create, store } = fixture(t);
	const host = new Orca(c);
	for (const key of ["is_owner", "policy", "PATH", "argv", "authorized"])
		assert.equal(
			execute(store, host, "create_workflow", { ...create, [key]: true }).error,
			"INVALID_INPUT",
		);
	for (const request_id of ["--from", "x;rm", "$(id)", "--agent=other"])
		assert.equal(
			execute(store, host, "create_workflow", { ...create, request_id }).error,
			"INVALID_INPUT",
		);
	for (const objective of [
		"Bearer abc",
		"sk-12345",
		"token=secret",
		"API_KEY: 1",
	]) {
		const result = execute(store, host, "create_workflow", {
			...create,
			objective,
		});
		assert.equal(result.error, "INVALID_INPUT");
		assert.ok(!JSON.stringify(result).includes(objective));
	}
	save({ ...c, orca: join(root, "evil.CmD") });
	assert.throws(() => load(home), /UNSUPPORTED/);
	save({
		...c,
		root: home,
		scope: { ...c.scope, workspace_id: `${c.scope.repo_id}::${home}` },
	});
	assert.throws(() => load(home), /OUT_OF_SCOPE/);
	save({ ...c, budget: { ...c.budget, starts: 100 } });
	assert.throws(() => new Store(home, load(home)), /PLAN_CHANGED/);
	if (process.platform !== "win32") {
		chmodSync(join(home, "owner.json"), 0o644);
		assert.throws(() => load(home), /AUTH_REQUIRED/);
	}
	const rev = revision(root);
	writeFileSync(join(root, "untracked"), "change");
	assert.notEqual(rev, revision(root));
	symlinkSync(
		home,
		join(root, "escape"),
		process.platform === "win32" ? "junction" : "dir",
	);
	assert.throws(() => revision(root), /OUT_OF_SCOPE/);
});
