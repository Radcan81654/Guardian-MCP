import { createHash } from "node:crypto";
import { z } from "zod";

export class Fault extends Error {}
export function requireFact(
	value: unknown,
	code = "INVALID_INPUT",
): asserts value {
	if (!value) throw new Fault(code);
}
export function errorCode(e: unknown) {
	return e instanceof Fault
		? e.message
		: e instanceof z.ZodError
			? "SCHEMA_MISMATCH"
			: "UNCONFIRMED";
}
export function hash(data: string | Buffer) {
	return createHash("sha256").update(data).digest("hex");
}
export function digest(value: unknown) {
	return hash(
		JSON.stringify(value, (_, v) =>
			v && typeof v === "object" && !Array.isArray(v)
				? Object.fromEntries(
						Object.keys(v)
							.sort()
							.map((k) => [k, v[k]]),
					)
				: v,
		),
	);
}
export const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/);
export const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const scope = z.strictObject({
	host_id: z.literal("local"),
	project_id: id,
	repo_id: id,
	workspace_id: z.string().min(1).max(2048),
	run_id: id,
});
export const platform = z.enum(["win32", "darwin", "linux"]);
export const safeText = z
	.string()
	.trim()
	.min(1)
	.max(2000)
	.refine(
		(s) =>
			!s.includes("\0") &&
			!/(?:bearer\s|sk-|token\s*[=:]|password\s*[=:]|api[_-]?key\s*[=:]|authorization\s*:|-----BEGIN .*PRIVATE KEY)/i.test(
				s,
			),
	);
export const commandSchema = z
	.array(
		z
			.string()
			.max(500)
			.refine((s) => s === s.trim() && safeText.safeParse(s).success),
	)
	.min(1)
	.max(32);
const check = z.strictObject({
	id,
	kind: z.enum(["review", "qa"]),
	platform,
	command: commandSchema,
});
const route = { model: id, account: id, provider: id.optional() };
const dev = z.strictObject({ agent: z.literal("dsh"), ...route });
const review = z.strictObject({ agent: z.literal("omp"), ...route });
export const owner = z
	.strictObject({
		scope,
		project_ref: id,
		allowed_plan_id: id,
		creator: id,
		root: z.string().min(1),
		orca: z.string().min(1),
		writes: z.boolean(),
		dispatch: z.boolean(),
		policyVersion: id,
		pollSeconds: z.int().min(10).max(600),
		reviewRoot: z.string().min(1).optional(),
		policy: z.strictObject({
			mode: z.enum(["suggest", "execute"]),
			gitStatus: z.enum(["off", "allow", "deny"]),
			until: z.int().nonnegative(),
		}),
		profiles: z.strictObject({
			development: dev,
			review,
			backup: dev.optional(),
		}),
		checks: z
			.array(check)
			.min(2)
			.max(32)
			.refine(
				(xs) =>
					new Set(xs.map((x) => x.id)).size === xs.length &&
					xs.some((x) => x.kind === "review") &&
					xs.some((x) => x.kind === "qa"),
			),
		budget: z.strictObject({
			repairs: z.int().min(0).max(10),
			retries: z.int().min(0).max(10),
			seconds: z.int().positive().max(604800),
			starts: z.int().positive().max(100),
			totalRetries: z.int().min(0).max(50),
		}),
	})
	.refine(
		(o) =>
			o.profiles.development.model !== o.profiles.review.model &&
			o.profiles.backup?.model !== o.profiles.review.model,
	);
export type Config = z.infer<typeof owner>;
export type Scope = Config["scope"];
export type Profile =
	Config["profiles"]["review"] | Config["profiles"]["development"];
export const inputs = {
	get_capabilities: z.strictObject({ host_id: id }),
	get_run_snapshot: z.strictObject({ scope }),
	get_worker_status: z.strictObject({ scope, dispatch_id: id }),
	detect_stalled_tasks: z.strictObject({ scope }),
	evaluate_operation: z.strictObject({ scope, approval_id: id }),
	verify_evidence: z.strictObject({ scope, revision: sha }),
	get_operation: z.strictObject({ scope, intent_id: id }),
	create_workflow: z.strictObject({
		project_ref: id,
		allowed_plan_id: id,
		objective: safeText,
		request_id: id,
	}),
	control_workflow: z.strictObject({
		scope,
		action: z.enum(["pause", "resume", "cancel"]),
		request_id: id,
	}),
	request_approval_decision: z.strictObject({
		scope,
		dispatch_id: id,
		approval_id: id,
		decision: z.enum(["ALLOW_ONCE", "DENY"]),
		request_id: id,
	}),
	request_recovery: z.strictObject({
		scope,
		task_id: id,
		dispatch_id: id,
		request_id: id,
	}),
};
export type Tool = keyof typeof inputs;
export type Input<T extends Tool> = z.infer<(typeof inputs)[T]>;
export type Stage =
	| "queued"
	| "developing"
	| "repairing"
	| "reviewing"
	| "testing"
	| "blocked"
	| "accepted"
	| "cancelled";
export type Verdict = "PASS" | "FAIL" | "BLOCKED";
export function advance(
	stage: "reviewing" | "testing",
	verdict: Verdict,
	rounds: number,
	max: number,
): Stage {
	if (verdict === "FAIL" && rounds < max) return "repairing";
	if (verdict !== "PASS") return "blocked";
	return stage === "reviewing" ? "testing" : "accepted";
}
export type Attempt = {
	task: string;
	dispatch: string;
	session: string | null;
	requested: Profile;
	actual: { provider: string; model: string } | null;
	stage: Stage;
	checkpoint: string;
	previous?: string;
	started: number;
	ended?: number;
	failure?: string;
	retries: number;
};
export type Prompt = {
	scope: Scope;
	dispatch: string;
	session: string;
	id: string;
	structured: boolean;
	pending: boolean;
	expires: number;
	argv: string[];
	cwd: string;
	hostAllows: boolean;
	interactiveOnly: boolean;
	once: { ALLOW_ONCE: string; DENY: string };
};
export function evaluate(c: Config, a: Attempt, p: Prompt, now: number) {
	if (
		!p.pending ||
		p.expires <= now ||
		a.ended !== undefined ||
		p.dispatch !== a.dispatch
	)
		return "IGNORE";
	if (
		p.structured !== true ||
		p.pending !== true ||
		!id.safeParse(p.id).success ||
		!id.safeParse(p.once?.ALLOW_ONCE).success ||
		!id.safeParse(p.once?.DENY).success ||
		p.once.ALLOW_ONCE === p.once.DENY ||
		!a.session ||
		a.session !== p.session ||
		digest(c.scope) !== digest(p.scope) ||
		p.interactiveOnly !== false ||
		p.hostAllows !== true ||
		!Number.isSafeInteger(p.expires) ||
		c.policy.until <= now ||
		p.cwd !== c.root ||
		digest(p.argv) !== digest(["git", "status"])
	)
		return "ASK_OWNER";
	return c.policy.gitStatus === "allow"
		? "ALLOW_ONCE"
		: c.policy.gitStatus === "deny"
			? "DENY"
			: "ASK_OWNER";
}
