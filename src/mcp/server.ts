import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
	CallToolRequestSchema,
	ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Host } from "../adapters/host.js";
import {
	digest,
	errorCode,
	evaluate,
	inputs,
	requireFact,
	type Tool,
} from "../domain/core.js";
import { revision, verify } from "../domain/evidence.js";
import { isWrite, type Store } from "../storage/store.js";
import { bindRoute } from "../adapters/profiles/routes.js";
import { classify, retryLimit } from "../domain/recovery.js";
import { load } from "../storage/config.js";

export function execute(db: Store, host: Host, name: string, raw: unknown) {
	const warnings: string[] = [];
	let source = "sqlite";
	function call() {
		requireFact(Object.hasOwn(inputs, name), "UNSUPPORTED");
		const tool = name as Tool,
			c = db.c;
		requireFact(!isWrite(tool) || c.writes, "AUTH_REQUIRED");
		requireFact(digest(load(db.home)) === digest(c), "PLAN_CHANGED");
		const parsed = inputs[tool].safeParse(raw);
		requireFact(parsed.success, "INVALID_INPUT");
		const p = parsed.data;
		if ("host_id" in p) {
			requireFact(p.host_id === c.scope.host_id, "OUT_OF_SCOPE");
			source = host.source;
			return host.capabilities();
		}
		if ("scope" in p) db.verifyScope(p.scope);
		if (tool === "get_operation")
			return db.operation(inputs.get_operation.parse(p).intent_id);
		if (isWrite(tool)) {
			const operation = db.submit(tool, p, (f) => {
				const a = f.attempts.at(-1);
				requireFact(
					a &&
						f.source === host.source &&
						c.dispatch &&
						!f.paused &&
						!f.pending &&
						!["cancelled", "accepted", "blocked"].includes(f.stage),
					"AUTH_REQUIRED",
				);
				host.ready();
				const s = host.observe(a);
				requireFact(
					s.dispatch === a.dispatch && s.task === a.task,
					"STALE_DISPATCH",
				);
				const status = classify(s);
				if (status === "BLOCKED" || status === "POLICY_BLOCKED")
					return { blocked: status };
				bindRoute(a, s.session, s.actual, f.attempts);
				if (tool === "request_approval_decision") {
					const request = inputs.request_approval_decision.parse(p);
					const prompt = s.prompt;
					requireFact(
						status === "WAITING" &&
							s.liveness === "live" &&
							prompt &&
							prompt.id === request.approval_id &&
							c.policy.mode === "execute" &&
							evaluate(c, a, prompt, Date.now()) === request.decision,
						"AUTH_REQUIRED",
					);
					requireFact(
						!db.db
							.prepare("SELECT id FROM approvals WHERE id=?")
							.get(prompt.id),
						"REQUEST_CONFLICT",
					);
					return { extra: digest(prompt) };
				}
				requireFact(
					status === "FAILED_CONFIRMED" && a.checkpoint === revision(c.root),
					"UNCONFIRMED",
				);
				const limit = retryLimit(c, f, a, s, Date.now());
				if (limit) requireFact(false, limit);
				return { extra: digest([a.dispatch, a.checkpoint]) };
			});
			if (
				operation.status === "rejected" &&
				operation.receipt?.stage === "blocked"
			)
				error = operation.receipt.code ?? "UNCONFIRMED";
			return operation;
		}
		const f = db.flow(),
			a = f?.attempts.at(-1);
		if (tool === "get_run_snapshot") {
			let native: unknown = null;
			if (f?.source === host.source && host.snapshot) {
				try {
					native = host.snapshot();
					source = host.source;
				} catch (e) {
					warnings.push(errorCode(e));
				}
			}
			if (!native)
				warnings.push("local durable state only; native coverage unknown");
			return {
				scope: c.scope,
				workflow: db.summary(),
				coverage: native ? "native_tasks" : "local",
				native,
				supervisor: db.status(),
			};
		}
		requireFact(f, "OUT_OF_SCOPE");
		if ("revision" in p) {
			requireFact(
				f.revision === p.revision && revision(c.root) === p.revision,
				"STALE_REVISION",
			);
			source = f.source;
			const v = verify(
				c,
				db.home,
				p.revision,
				f.attempts,
				f.reports.filter((r) => r.revision === p.revision),
			);
			return {
				...v,
				defects: v.defects.map((d) => ({
					severity: d.severity,
					line: d.line,
					location_hash: digest(d.file),
				})),
				accepted:
					f.stage === "accepted" && v.verdict === "PASS" && source === "orca",
			};
		}
		requireFact(
			a && a.ended === undefined && f.source === host.source,
			"STALE_DISPATCH",
		);
		if ("dispatch_id" in p)
			requireFact(a.dispatch === p.dispatch_id, "STALE_DISPATCH");
		source = host.source;
		const s = host.observe(a);
		requireFact(
			s.dispatch === a.dispatch && s.task === a.task,
			"STALE_DISPATCH",
		);
		if ("approval_id" in p) {
			requireFact(s.prompt && s.prompt.id === p.approval_id, "UNSUPPORTED");
			bindRoute(a, s.session, s.actual, f.attempts);
			const seen = db.db
				.prepare("SELECT id FROM approvals WHERE id=?")
				.get(p.approval_id);
			return {
				decision: seen
					? "IGNORE"
					: classify(s) === "WAITING" && s.liveness === "live"
						? evaluate(c, a, s.prompt, Date.now())
						: "ASK_OWNER",
				mode: "suggest",
				action_hash: digest(s.prompt),
			};
		}
		if (tool === "detect_stalled_tasks")
			return {
				candidate:
					s.state === "unknown" ||
					(s.state === "active" &&
						s.lastActivity !== null &&
						Date.now() - s.lastActivity > 300000),
				state: s.state,
				liveness: s.liveness,
				lastActivity: s.lastActivity,
				recommendation: s.state === "waiting" ? "wait" : "reconcile",
			};
		return {
			dispatch: a.dispatch,
			task: a.task,
			actual: s.actual ?? "unknown",
			state: s.state,
			liveness: s.liveness,
			lastActivity: s.lastActivity,
			waiting: s.prompt?.id ?? null,
		};
	}
	let data: unknown = null,
		error: string | null = null;
	try {
		data = call();
	} catch (e) {
		error = errorCode(e);
	}
	return {
		schema_version: "2.0",
		observed_at: new Date().toISOString(),
		source,
		data,
		warnings,
		error,
	};
}
export async function serve(db: Store, host: Host) {
	const server = new Server(
		{ name: "guardian", version: "2.0.0" },
		{ capabilities: { tools: {} } },
	);
	server.setRequestHandler(ListToolsRequestSchema, async () => ({
		tools: (Object.keys(inputs) as Tool[])
			.filter((name) => db.c.writes || !isWrite(name))
			.map((name) => ({
				name,
				description: isWrite(name)
					? "Submit scoped intent, not proof of execution"
					: "Read scoped status or recommendation",
				inputSchema: z.toJSONSchema(inputs[name], { target: "draft-7" }) as {
					type: "object";
				},
				annotations: { readOnlyHint: !isWrite(name) },
			})),
	}));
	server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
		const result = execute(db, host, params.name, params.arguments);
		return {
			content: [{ type: "text" as const, text: JSON.stringify(result) }],
			structuredContent: result,
			isError: result.error !== null,
		};
	});
	await server.connect(new StdioServerTransport());
}
