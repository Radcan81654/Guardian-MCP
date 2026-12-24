import type { TestContext } from "node:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
	readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Attempt,
	type Config,
	type Prompt,
	owner,
} from "../src/domain/core.js";
import { load } from "../src/storage/config.js";
import { Store } from "../src/storage/store.js";

export function fixture(t: TestContext, writes = true, dispatch = false) {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "guardian 合约 "))),
		root = join(base, "test repo"),
		home = join(base, "owner");
	for (const d of [root, home, join(home, "evidence")])
		mkdirSync(d, { mode: 0o700 });
	writeFileSync(join(root, "math.cjs"), "module.exports=(a,b)=>a-b\n");
	const template = owner.parse(
		JSON.parse(readFileSync("examples/owner.json", "utf8")),
	);
	for (const check of template.checks)
		check.platform = process.platform as typeof check.platform;
	if (dispatch) {
		template.dispatch = true;
		template.policy = {
			mode: "execute",
			until: Date.now() + 3600000,
			gitStatus: "allow",
		};
	}
	const config = {
		...template,
		root,
		orca: realpathSync(process.execPath),
		writes,
		scope: {
			...template.scope,
			workspace_id: `${template.scope.repo_id}::${root}`,
		},
	};
	const save = (c: Config) =>
		writeFileSync(join(home, "owner.json"), JSON.stringify(c), { mode: 0o600 });
	save(config);
	const c = load(home),
		opened: Store[] = [];
	const reopen = () => {
		const s = new Store(home, c);
		opened.push(s);
		chmodSync(join(home, "state.sqlite"), 0o600);
		return s;
	};
	const store = reopen();
	t.after(() => {
		for (const s of opened) s.close();
		rmSync(base, { recursive: true, force: true });
	});
	const create = {
		request_id: "r",
		objective: "correct addition",
		project_ref: c.project_ref,
		allowed_plan_id: c.allowed_plan_id,
	};
	return { root, home, c, store, create, reopen, save };
}
export function attempt(c: Config): Attempt {
	return {
		stage: "developing",
		dispatch: "d1",
		session: "s1",
		task: "t1",
		requested: c.profiles.development,
		actual: { model: c.profiles.development.model, provider: "p" },
		checkpoint: "initial",
		started: 100,
		retries: 0,
	};
}
export function prompt(c: Config): Prompt {
	return {
		scope: c.scope,
		id: "p1",
		structured: true,
		dispatch: "d1",
		session: "s1",
		pending: true,
		expires: 300,
		argv: ["git", "status"],
		cwd: c.root,
		hostAllows: true,
		interactiveOnly: false,
		once: { ALLOW_ONCE: "allow-once", DENY: "deny-once" },
	};
}
