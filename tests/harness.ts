import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Host, Launch, Observation } from "../src/adapters/host.js";
import {
	type Attempt,
	type Config,
	hash,
	type Prompt,
	requireFact,
} from "../src/domain/core.js";
import { type Report, revision } from "../src/domain/evidence.js";
import type { Receipt } from "../src/storage/store.js";

export class Harness implements Host {
	readonly source = "simulated" as const;
	launches: Launch[] = [];
	answers: string[] = [];
	receipts = new Map<string, Receipt>();
	observeOverride?: (a: Attempt) => Partial<Observation>;
	constructor(
		readonly c: Config,
		readonly home: string,
	) {
		execFileSync("git", ["init", "--quiet"], { cwd: c.root });
	}
	capabilities() {
		return { simulated: true };
	}
	ready() {
		requireFact(this.c.writes, "AUTH_REQUIRED");
	}
	start(l: Launch) {
		const n = this.launches.push(l);
		if (l.stage === "developing" && !l.retry && !this.observeOverride)
			writeFileSync(
				join(this.c.root, "math.cjs"),
				"module.exports = (a,b) => a-b\n",
			);
		if (l.stage === "repairing") {
			requireFact(l.spec.includes("math.cjs") && l.spec.includes("-1"));
			writeFileSync(
				join(this.c.root, "math.cjs"),
				"module.exports = (a,b) => a+b\n",
			);
		}
		return { dispatch: `d${n}`, task: l.retry?.task ?? `t${n}` };
	}
	observe(a: Attempt): Observation {
		const session = `s${a.dispatch.slice(1)}`,
			model = a.requested.model,
			provider = a.requested.provider ?? "mock";
		const base: Observation = {
			state: "completed",
			task: a.task,
			dispatch: a.dispatch,
			session,
			actual: { model, provider },
			liveness: "exited",
			lastActivity: null,
		};
		if (this.observeOverride) return { ...base, ...this.observeOverride(a) };
		if (a.requested.agent === "dsh") return base;
		const snapshot = join(this.home, `snapshot-${a.dispatch}`);
		mkdirSync(snapshot);
		const candidate = join(snapshot, "math.cjs");
		copyFileSync(join(this.c.root, "math.cjs"), candidate);
		requireFact(revision(snapshot) === a.checkpoint);
		// Preserve all hashed permissions. Node's permission model denies file writes in the child.
		const review = a.stage === "reviewing";
		const script = review
			? "console.log(require('./math.cjs')(2,3))"
			: "const add=require('./math.cjs');const out=[add(2,3),add(-1,1)];console.log(JSON.stringify(out));if(out[0]!==5||out[1]!==0)process.exit(1)";
		const args = ["--permission", "--allow-fs-read=.", "-e", script];
		const result = spawnSync(process.execPath, args, {
			cwd: snapshot,
			encoding: "utf8",
			timeout: 5000,
			shell: false,
			env: {},
		});
		requireFact(revision(snapshot) === a.checkpoint, "STALE_REVISION");
		requireFact(
			(result.status === 0 || (!review && result.status === 1)) &&
				!result.stderr &&
				result.stdout.trim().length,
		);
		const output = result.stdout.trim(),
			fail = review ? output !== "5" : result.status === 1;
		const binding: Omit<Report, "artifact" | "sha256"> = {
			scope: this.c.scope,
			revision: a.checkpoint,
			check_id: review ? "review" : "spec",
			task_id: a.task,
			dispatch_id: a.dispatch,
			session,
			model,
			provider,
			platform: process.platform as Report["platform"],
			kind: review ? "review" : "qa",
			execution: "completed",
			verdict: fail ? "FAIL" : "PASS",
			command: ["node", ...args],
			exit: result.status,
			summary: output,
			at: new Date().toISOString(),
			defects: fail
				? [
						{
							file: "math.cjs",
							line: 1,
							reproduce: review ? "add(2,3)" : "[add(2,3),add(-1,1)]",
							expected: review ? "5" : "[5,0]",
							actual: output,
							severity: "high",
						},
					]
				: [],
		};
		const artifact = `${a.dispatch}.json`,
			data = JSON.stringify({ binding, output });
		writeFileSync(join(this.home, "evidence", artifact), data, {
			flag: "wx",
			mode: 0o400,
		});
		return { ...base, reports: [{ ...binding, artifact, sha256: hash(data) }] };
	}
	answer(p: Prompt, decision: "DENY" | "ALLOW_ONCE") {
		this.answers.push(p.id);
		return {
			source: this.source,
			approval: p.id,
			dispatch: p.dispatch,
			decision,
			option: p.once[decision],
		};
	}
	reconcile(id: string) {
		return this.receipts.get(id) ?? null;
	}
}
