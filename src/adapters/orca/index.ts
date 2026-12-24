import { z } from "zod";
import {
	type Attempt,
	type Config,
	type Prompt,
	digest,
	id,
	requireFact,
} from "../../domain/core.js";
import { revision } from "../../domain/evidence.js";
import type { Host, Launch, Observation } from "../host.js";
import { json } from "./command.js";
import { doctor, environment } from "./doctor.js";
import { profiles } from "../profiles/routes.js";
import { tasks } from "./tasks.js";

export function decisionOption(
	value: unknown,
	p: Prompt,
	decision: "ALLOW_ONCE" | "DENY",
) {
	const result = z
		.object({ approvalId: id, allowed: id.optional(), denied: id.optional() })
		.parse(value);
	const option = decision === "ALLOW_ONCE" ? result.allowed : result.denied;
	requireFact(
		option &&
			option === p.once[decision] &&
			!(result.allowed && result.denied) &&
			result.approvalId === p.id,
		"UNCONFIRMED",
	);
	return option;
}

export function parseWorker(
	value: unknown,
	c: Config,
	a: Attempt,
): Observation {
	const w = z
		.object({
			dispatch: z.object({ id, taskId: id, runId: id, status: id }),
			worker: z.object({ dispatchId: id, worktreeId: z.string(), state: id }),
			projection: z.object({
				host: z.object({ id }),
				liveness: z.object({
					verdict: z.enum(["live", "exited", "unverifiable"]),
				}),
				evidence: z
					.object({ lastObservedAt: z.number().nullable() })
					.optional(),
				stage: z.object({
					activity: z.string(),
					backgroundWait: z.object({}).optional(),
					modelWait: z.object({}).optional(),
				}),
			}),
			observation: z
				.object({ agentWait: z.object({}).nullable().optional() })
				.optional(),
			server: z.never().optional(),
			coordinatedFrom: z.null().optional(),
		})
		.parse(value);
	const workspace =
		a.requested.agent === "omp" && c.reviewRoot
			? `${c.scope.repo_id}::${c.reviewRoot}`
			: c.scope.workspace_id;
	requireFact(
		w.dispatch.runId === c.scope.run_id &&
			w.worker.worktreeId === workspace &&
			w.projection.host.id === c.scope.host_id,
		"OUT_OF_SCOPE",
	);
	requireFact(
		w.dispatch.id === a.dispatch &&
			w.worker.dispatchId === a.dispatch &&
			w.dispatch.taskId === a.task,
		"STALE_DISPATCH",
	);
	const liveness = w.projection.liveness.verdict,
		wait = w.observation?.agentWait;
	// Neither a terminal handle nor projection.provider proves session or actual inference route.
	const state =
		wait || w.projection.stage.backgroundWait
			? "waiting"
			: w.dispatch.status === "completed"
				? "completed"
				: w.dispatch.status === "failed" && liveness === "exited"
					? "failed"
					: wait === null &&
							liveness === "live" &&
							["dispatched", "active"].includes(w.dispatch.status) &&
							!w.projection.stage.modelWait
						? "active"
						: "unknown";
	return {
		dispatch: a.dispatch,
		task: a.task,
		session: null,
		actual: null,
		state,
		liveness,
		lastActivity: w.projection.evidence?.lastObservedAt ?? null,
	};
}
export class Orca implements Host {
	readonly source = "orca" as const;
	readonly guardsWrites = true;
	constructor(readonly c: Config) {}
	capabilities() {
		return doctor(this.c);
	}
	private bound() {
		const { match, runtime } = environment(this.c);
		requireFact(match, "OUT_OF_SCOPE");
		requireFact(runtime.appVersion === "1.4.316", "UNSUPPORTED");
		const { run } = z
			.object({ run: z.object({ id }).nullable() })
			.parse(json(this.c, ["orchestration", "run-current", "--full"]));
		requireFact(run?.id === this.c.scope.run_id, "requires_coordinator");
	}
	ready() {
		requireFact(this.c.dispatch && this.c.writes, "AUTH_REQUIRED");
		this.bound();
		const caps = this.capabilities();
		requireFact(
			caps.cli === caps.runtime && caps.installed.length === 2,
			"UNSUPPORTED",
		);
		const routes = profiles(this.c);
		requireFact(
			routes.development === "configured_match" &&
				routes.review === "configured_match",
			"MODEL_UNVERIFIED",
		);
	}
	snapshot() {
		this.bound();
		return tasks(this.c);
	}
	observe(a: Attempt) {
		const task = this.snapshot().find((t) => t.id === a.task);
		requireFact(task && task.dispatch_id === a.dispatch, "STALE_DISPATCH");
		return parseWorker(
			json(this.c, [
				"orchestration",
				"worker-show",
				"--dispatch",
				id.parse(a.dispatch),
				"--full",
			]),
			this.c,
			a,
		);
	}
	start(plan: Launch, guard: () => void) {
		this.ready();
		const c = this.c;
		requireFact(
			digest(plan.profile) ===
				digest(
					plan.profile.agent === "omp"
						? c.profiles.review
						: c.profiles.development,
				),
			"UNSUPPORTED",
		);
		const current = tasks(c),
			known = plan.known ?? [];
		requireFact(
			current.length === known.length &&
				current.every(
					(t) =>
						known.includes(t.id) &&
						(t.id === plan.retry?.task
							? t.dispatch_id === plan.retry.dispatch &&
								["failed", "ready"].includes(t.status)
							: t.status === "completed"),
				),
			"OUT_OF_SCOPE",
		);
		let workspace = c.scope.workspace_id;
		if (plan.profile.agent === "omp") {
			requireFact(
				c.reviewRoot && revision(c.reviewRoot) === plan.checkpoint,
				"READ_ONLY_WORKSPACE_REQUIRED",
			);
			workspace = `${c.scope.repo_id}::${c.reviewRoot}`;
			const { worktree } = z
				.object({
					worktree: z.object({
						id: z.literal(workspace),
						hostId: z.literal("local"),
						projectId: z.literal(c.scope.project_id),
						repoId: z.literal(c.scope.repo_id),
						path: z.literal(c.reviewRoot),
					}),
				})
				.parse(json(c, ["worktree", "show", "--worktree", `id:${workspace}`]));
			workspace = worktree.id;
		}
		const args = [
			"orchestration",
			"worker-start",
			"--run",
			c.scope.run_id,
			"--agent",
			plan.profile.agent,
			"--worktree",
			`id:${workspace}`,
			"--full",
		];
		if (plan.retry)
			args.push(
				"--task",
				id.parse(plan.retry.task),
				"--retry-of",
				id.parse(plan.retry.dispatch),
			);
		else args.push("--spec-file", "-");
		requireFact(revision(c.root) === plan.checkpoint, "STALE_REVISION");
		guard();
		const r = z
			.object({
				run: z.object({ id }),
				dispatchId: id,
				taskId: id,
				state: z.literal("ready"),
				failedStage: z.never().optional(),
			})
			.parse(json(c, args, plan.retry ? undefined : plan.spec));
		requireFact(
			r.run.id === c.scope.run_id &&
				(!plan.retry || plan.retry.task === r.taskId),
			"UNCONFIRMED",
		);
		return { task: r.taskId, dispatch: r.dispatchId };
	}
	answer(p: Prompt, decision: "ALLOW_ONCE" | "DENY", guard: () => void) {
		this.ready();
		const allow = decision === "ALLOW_ONCE";
		guard();
		const option = decisionOption(
			json(this.c, [
				"orchestration",
				allow ? "approve" : "deny",
				"--dispatch",
				id.parse(p.dispatch),
				"--prompt",
				id.parse(p.id),
				"--reason",
				"Guardian exact owner rule",
			]),
			p,
			decision,
		);
		return {
			source: this.source,
			approval: p.id,
			dispatch: p.dispatch,
			decision,
			option,
		};
	}
	reconcile(_intent: string) {
		// No Guardian intent id in the native receipt index. A matching title is not ownership.
		this.snapshot();
		return null;
	}
}
