import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Controller } from "../../src/supervisor/controller.js";
import { classify } from "../../src/domain/recovery.js";
import { execute } from "../../src/mcp/server.js";
import { fixture, prompt } from "../support.js";
import { Harness } from "../harness.js";
import type { Observation } from "../../src/adapters/host.js";
import { Fault } from "../../src/domain/core.js";

const failed: Partial<Observation> = {
	state: "failed",
	retriesEnded: true,
	effects: "none",
	fault: "disconnect",
	liveness: "exited",
};
function scenario(t: TestContext) {
	const env = fixture(t, true, true);
	const { c, home, store, create } = env;
	const host = new Harness(c, home);
	const clock = { time: Date.now(), now: () => clock.time, random: () => 0 };
	store.submit("create_workflow", create);
	const flow = store.flow();
	assert.ok(flow);
	clock.time = flow.created;
	const ctl = new Controller(store, host, clock);
	t.after(() => ctl.close());
	host.observeOverride = () => ({ state: "active", liveness: "live" });
	return { ...env, host, clock, ctl };
}
test("lost, request retries and waits retain only one active dispatch; unrelated side effects block", (t) => {
	const { host, ctl, clock, store } = scenario(t);
	ctl.tick();
	for (const change of [
		{ state: "unknown" },
		{ liveness: "unverifiable" },
		{ state: "waiting" },
		{ retriesEnded: false },
		{ effects: "unknown" },
	] as Partial<Observation>[]) {
		host.observeOverride = () => ({ ...failed, ...change });
		clock.time += 100000;
		ctl.tick();
		ctl.tick();
		assert.equal(host.launches.length, 1);
	}
	assert.equal(store.flow()?.retries, 0);
});
test("restart preserves Retry-After, retry lineage, max 2 and global budget", (t) => {
	const { host, ctl, clock, reopen, store } = scenario(t);
	ctl.tick();
	host.observeOverride = () => ({
		...failed,
		fault: "429",
		retryAfterMs: 25000,
	});
	ctl.tick();
	clock.time += 24999;
	ctl.tick();
	ctl.close();
	assert.equal(host.launches.length, 1);
	const second = new Controller(reopen(), host, clock);
	t.after(() => second.close());
	clock.time++;
	second.tick();
	assert.equal(host.launches[1].retry?.dispatch, "d1");
	host.observeOverride = () => failed;
	second.tick();
	clock.time += 59999;
	second.tick();
	assert.equal(host.launches.length, 2);
	clock.time++;
	second.tick();
	second.tick();
	assert.equal(store.flow()?.reason, "BUDGET_EXHAUSTED");
	assert.equal(store.flow()?.retries, 2);
	assert.equal(host.launches[2].retry?.dispatch, "d2");
});
test("native answer checked twice, once only; stale MCP approval refused", (t) => {
	const { host, c, ctl, clock, store } = scenario(t);
	ctl.tick();
	const p = { ...prompt(c), expires: clock.time + 60000 };
	host.observeOverride = () => ({
		state: "waiting",
		liveness: "live",
		prompt: p,
	});
	ctl.tick();
	ctl.tick();
	assert.deepEqual(host.answers, ["p1"]);
	const req = {
		scope: c.scope,
		request_id: "a1",
		approval_id: p.id,
		decision: "ALLOW_ONCE",
		dispatch_id: "old",
	};
	assert.equal(
		execute(store, host, "request_approval_decision", req).error,
		"STALE_DISPATCH",
	);
	let reads = 0;
	host.observeOverride = () => ({
		state: "waiting",
		liveness: "live",
		prompt: { ...p, id: "p2", pending: ++reads === 1 },
	});
	ctl.tick();
	assert.deepEqual(host.answers, ["p1"]);
	assert.equal(store.flow()?.pending, undefined);
	host.observeOverride = () => ({ state: "completed", liveness: "exited" });
	ctl.tick();
	assert.equal(store.flow()?.stage, "reviewing");
});
test("crash after external launch: no blind replay, reconcile by receipt only", (t) => {
	const { host, ctl, clock, store, reopen } = scenario(t);
	ctl.afterEffect = () => {
		throw new Error("crash");
	};
	assert.throws(() => ctl.tick(), /crash/);
	ctl.close();
	const next = new Controller(reopen(), host, clock);
	t.after(() => next.close());
	next.tick();
	next.tick();
	const pending = store.flow()?.pending;
	assert.ok(pending);
	assert.equal(store.operation(pending).status, "unconfirmed");
	assert.equal(host.launches.length, 1);
	host.receipts.set(pending, {
		source: "simulated",
		dispatch: "d1",
		task: "t1",
	});
	next.tick();
	next.tick();
	assert.equal(store.operation(pending).status, "succeeded");
	assert.equal(host.launches.length, 1);
});
test("approval crash never answers twice after restart", (t) => {
	const { host, c, ctl, clock, reopen, store } = scenario(t);
	ctl.tick();
	host.observeOverride = () => ({
		state: "waiting",
		liveness: "unverifiable",
		prompt: { ...prompt(c), expires: clock.time + 60000 },
	});
	ctl.tick();
	assert.deepEqual(host.answers, []);
	host.observeOverride = () => ({
		state: "waiting",
		liveness: "live",
		prompt: { ...prompt(c), expires: clock.time + 60000 },
	});
	ctl.afterEffect = () => {
		throw new Error("crash");
	};
	assert.throws(() => ctl.tick(), /crash/);
	ctl.close();
	const next = new Controller(reopen(), host, clock);
	t.after(() => next.close());
	next.tick();
	next.tick();
	assert.deepEqual(host.answers, ["p1"]);
	assert.equal(store.flow()?.reason, "UNCONFIRMED");
});
test("changed files and terminal faults block; no repeat after timeout", (t) => {
	const { host, ctl, store, root } = scenario(t);
	ctl.tick();
	writeFileSync(join(root, "unexpected"), "x");
	host.observeOverride = () => failed;
	ctl.tick();
	assert.equal(store.flow()?.stage, "blocked");
	assert.equal(host.launches.length, 1);
	const a = store.flow()?.attempts[0];
	assert.ok(a);
	for (const fault of [
		"auth",
		"permission",
		"config",
		"environment",
		"safety",
	] as const)
		assert.match(classify({ ...host.observe(a), fault }), /BLOCKED/);
});
test("two controllers, pause/resume, limit and stop without killing worker", (t) => {
	const { store, c, host, clock, ctl, reopen } = scenario(t);
	assert.throws(() => new Controller(reopen(), host, clock), /CONTROLLER_BUSY/);
	const control = (action: string) =>
		store.submit("control_workflow", {
			scope: c.scope,
			action,
			request_id: action,
		});
	control("pause");
	ctl.tick();
	assert.equal(host.launches.length, 0);
	control("resume");
	ctl.tick();
	assert.equal(host.launches.length, 1);
	clock.time += c.budget.seconds * 1000;
	ctl.tick();
	assert.equal(store.flow()?.reason, "BUDGET_EXHAUSTED");
	ctl.close();
	assert.equal(store.status().mode, "stopped");
	assert.equal(host.launches.length, 1);
});

test("scoped MCP decision and recovery consume one durable request each", (t) => {
	const { c, host, ctl, store, clock } = scenario(t);
	ctl.tick();
	const p = { ...prompt(c), expires: clock.time + 60000 };
	host.observeOverride = () => ({
		state: "waiting",
		prompt: p,
		liveness: "live",
	});
	const req = {
		scope: c.scope,
		request_id: "approve",
		approval_id: p.id,
		decision: "ALLOW_ONCE",
		dispatch_id: "d1",
	};
	const result = execute(store, host, "request_approval_decision", req);
	const operation = z.object({ intent_id: z.string().uuid() });
	assert.equal(result.error, null);
	const intent = operation.parse(result.data).intent_id;
	ctl.tick();
	assert.equal(store.operation(intent).receipt?.approval, p.id);
	assert.equal(
		operation.parse(execute(store, host, "request_approval_decision", req).data)
			.intent_id,
		intent,
	);
	host.observeOverride = () => failed;
	const retry = execute(store, host, "request_recovery", {
		scope: c.scope,
		request_id: "recover",
		dispatch_id: "d1",
		task_id: "t1",
	});
	assert.equal(retry.error, null);
	ctl.tick();
	clock.time += 15000;
	ctl.tick();
	assert.equal(
		store.operation(operation.parse(retry.data).intent_id).receipt?.dispatch,
		"d2",
	);
});
test("cancel while a launch is unconfirmed remains final after reconciliation", (t) => {
	const { host, ctl, store, c } = scenario(t);
	host.start = () => {
		throw new Error("lost response");
	};
	ctl.tick();
	const pending = store.flow()?.pending;
	assert.ok(pending);
	store.submit("control_workflow", {
		scope: c.scope,
		action: "cancel",
		request_id: "stop",
	});
	host.receipts.set(pending, {
		source: "simulated",
		dispatch: "d1",
		task: "t1",
	});
	ctl.tick();
	ctl.tick();
	assert.equal(store.flow()?.stage, "cancelled");
	assert.equal(store.flow()?.attempts.length, 1);
});

test("cancel is not starved by more than one page of recovery intents", (t) => {
	const { store, host, ctl, c } = scenario(t);
	ctl.tick();
	host.observeOverride = () => failed;
	for (let i = 0; i < 51; i++)
		assert.equal(
			execute(store, host, "request_recovery", {
				scope: c.scope,
				task_id: "t1",
				dispatch_id: "d1",
				request_id: `r${i}`,
			}).error,
			null,
		);
	store.submit("control_workflow", {
		scope: c.scope,
		action: "cancel",
		request_id: "end",
	});
	ctl.tick();
	assert.equal(store.flow()?.stage, "cancelled");
	assert.deepEqual(store.queue(), []);
	assert.equal(host.launches.length, 1);
});
test("transient freeze IO failure keeps the same dispatch", (t) => {
	const { store, host, ctl, root } = scenario(t);
	ctl.tick();
	host.observeOverride = () => {
		renameSync(root, `${root}-offline`);
		return { state: "completed" };
	};
	ctl.tick();
	renameSync(`${root}-offline`, root);
	host.observeOverride = () => ({ state: "completed" });
	ctl.tick();
	assert.equal(host.launches.length, 1);
	assert.equal(store.flow()?.stage, "reviewing");
});
for (const change of ["quota", "deadline", "delay"] as const)
	test(`last boundary recheck: ${change}`, (t) => {
		const { host, ctl, clock, c } = scenario(t);
		ctl.tick();
		host.observeOverride = () => failed;
		ctl.tick();
		clock.time += 15000;
		let reads = 0;
		host.observeOverride = () => {
			if (++reads === 1) return failed;
			if (change === "deadline") clock.time += c.budget.seconds * 1000;
			return {
				...failed,
				...(change === "quota"
					? { fault: "quota" as const }
					: change === "delay"
						? { retryAfterMs: 60000 }
						: {}),
			};
		};
		ctl.tick();
		assert.equal(host.launches.length, 1);
	});
test("reconciliation uses durable dispatch time, not receipt time", (t) => {
	const { host, store, ctl, clock } = scenario(t),
		start = clock.time;
	host.start = () => {
		throw new Error("unknown");
	};
	ctl.tick();
	const pending = store.flow()?.pending;
	assert.ok(pending);
	clock.time += 9000;
	host.receipts.set(pending, {
		source: "simulated",
		dispatch: "d1",
		task: "t1",
	});
	ctl.tick();
	assert.equal(store.flow()?.attempts[0].started, start);
});
test("deadline at reservation blocks workflow without terminating supervisor", (t) => {
	const { clock, store, ctl, c } = scenario(t);
	let reads = 0;
	clock.now = () => clock.time + (++reads >= 2 ? c.budget.seconds * 1000 : 0);
	ctl.tick();
	assert.equal(store.flow()?.reason, "BUDGET_EXHAUSTED");
	assert.equal(store.status().mode, "running");
});

test("retry preflight timeout stays passive across restart; no budget consumed until write", (t) => {
	const { store, host, clock, ctl, reopen } = scenario(t);
	ctl.tick();
	let reads = 0;
	host.observeOverride = () => {
		if (++reads === 3) throw new Fault("TIMEOUT");
		return failed;
	};
	ctl.tick();
	clock.time += 15000;
	ctl.tick();
	assert.equal(store.flow()?.reason, "TIMEOUT");
	assert.equal(store.flow()?.retries, 0);
	assert.equal(host.launches.length, 1);
	ctl.close();
	const next = new Controller(reopen(), host, clock);
	t.after(() => next.close());
	next.tick();
	assert.equal(host.launches.length, 2);
	assert.equal(host.launches[1].retry?.dispatch, "d1");
	assert.equal(store.flow()?.retries, 1);
});
for (const when of ["preflight", "mutation"])
	test(`approval timeout during ${when}`, (t) => {
		const { store, host, c, clock, ctl } = scenario(t);
		ctl.tick();
		let reads = 0;
		const p = { ...prompt(c), expires: clock.time + 60000 };
		host.observeOverride = () => {
			if (++reads === 2 && when === "preflight") throw new Fault("TIMEOUT");
			return { state: "waiting", liveness: "live", prompt: p };
		};
		if (when === "mutation")
			host.answer = () => {
				host.answers.push(p.id);
				throw new Fault("TIMEOUT");
			};
		ctl.tick();
		ctl.tick();
		ctl.tick();
		assert.deepEqual(host.answers, ["p1"]);
		assert.equal(Boolean(store.flow()?.pending), when === "mutation");
	});
test("MCP preflight pins first review session even across stale controller read", (t) => {
	const { store, host, c, ctl, clock } = scenario(t);
	host.observeOverride = undefined;
	clock.now = Date.now;
	for (let n = 0; n < 7; n++) ctl.tick();
	const stale = store.flow();
	assert.ok(stale);
	assert.equal(stale.stage, "reviewing");
	const p = {
		...prompt(c),
		session: "review-first",
		dispatch: "d4",
		expires: Date.now() + 60000,
	};
	host.observeOverride = () => ({
		state: "waiting",
		liveness: "live",
		prompt: p,
		session: p.session,
	});
	const r = execute(store, host, "request_approval_decision", {
		scope: c.scope,
		request_id: "observe",
		decision: "ALLOW_ONCE",
		approval_id: p.id,
		dispatch_id: p.dispatch,
	});
	assert.equal(r.error, null);
	assert.equal(store.flow()?.attempts.at(-1)?.session, p.session);
	assert.throws(() => store.tx(() => store.save(stale)), /CONTROL_PENDING/);
	host.observeOverride = undefined;
	ctl.tick();
	assert.equal(store.flow()?.reason, "SESSION_CONFLICT");
	assert.equal(store.flow()?.stage, "blocked");
});
for (const kind of ["retry", "approval"] as const)
	test(`terminal fault on second ${kind} observation survives restart`, (t) => {
		const { store, host, c, clock, ctl, reopen } = scenario(t);
		ctl.tick();
		let reads = 0;
		const p = { ...prompt(c), expires: clock.time + 60000 };
		const fault = kind === "retry" ? "safety" : "auth";
		host.observeOverride = () => {
			const terminal = ++reads === (kind === "retry" ? 3 : 2);
			return kind === "retry"
				? { ...failed, fault: terminal ? fault : "disconnect" }
				: {
						state: "waiting",
						liveness: "live",
						prompt: p,
						fault: terminal ? fault : undefined,
					};
		};
		ctl.tick();
		clock.time += 15000;
		ctl.tick();
		ctl.close();
		const next = new Controller(reopen(), host, clock);
		t.after(() => next.close());
		next.tick();
		assert.equal(store.flow()?.stage, "blocked");
		assert.equal(
			store.flow()?.reason,
			fault === "safety" ? "POLICY_BLOCKED" : "BLOCKED",
		);
		assert.equal(store.flow()?.retries, 0);
		assert.equal(host.launches.length, 1);
		assert.deepEqual(host.answers, []);
	});

for (const tool of ["request_approval_decision", "request_recovery"] as const) {
	for (const fault of ["safety", "auth"] as const) {
		test(`${tool} persists ${fault} before restart and ignores later disconnect`, (t) => {
			const { c, store, ctl, reopen, host, clock } = scenario(t);
			ctl.tick();
			const req = {
				scope: c.scope,
				request_id: "terminal",
				dispatch_id: "d1",
				...(tool === "request_recovery"
					? { task_id: "t1" }
					: { approval_id: "p1", decision: "ALLOW_ONCE" }),
			};
			const code = fault === "safety" ? "POLICY_BLOCKED" : "BLOCKED";
			host.observeOverride = () => ({
				...failed,
				fault,
				session: null,
				actual: null,
			});
			const result = execute(reopen(), host, tool, req);
			assert.equal(result.error, code);
			const op = z
				.object({
					intent_id: z.string().uuid(),
					status: z.literal("rejected"),
					receipt: z.object({
						code: z.literal(code),
						dispatch: z.literal("d1"),
						task: z.literal("t1"),
					}),
				})
				.parse(result.data);
			assert.equal(store.flow()?.interrupted, "developing");
			ctl.close();
			const db = reopen(),
				next = new Controller(db, host, clock);
			t.after(() => next.close());
			host.observeOverride = () => failed;
			const replay = execute(db, host, tool, req);
			assert.equal(replay.error, code);
			assert.deepEqual(replay.data, result.data);
			assert.deepEqual(
				execute(db, host, "get_operation", {
					scope: c.scope,
					intent_id: op.intent_id,
				}).data,
				result.data,
			);
			db.submit("control_workflow", {
				scope: c.scope,
				action: "resume",
				request_id: "resume",
			});
			next.tick();
			clock.time += 60001;
			next.tick();
			assert.equal(db.flow()?.stage, "blocked");
			assert.equal(db.flow()?.reason, code);
			assert.equal(db.flow()?.retries, 0);
			assert.equal(host.launches.length, 1);
			assert.deepEqual(host.answers, []);
		});
	}
}

test("MCP refusal fences an in-flight retry reservation on another SQLite connection", (t) => {
	const { c, store, ctl, host, clock, reopen } = scenario(t);
	ctl.tick();
	host.observeOverride = () => failed;
	const mcp = reopen(),
		req = {
			scope: c.scope,
			dispatch_id: "d1",
			task_id: "t1",
			request_id: "earlier",
		};
	const queued = execute(mcp, host, "request_recovery", req);
	const earlier = z
		.object({ intent_id: z.string(), status: z.literal("queued") })
		.parse(queued.data);
	ctl.tick();
	clock.time += 15000;
	const stale = store.flow();
	assert.ok(stale?.retryAt);
	const observer = new Harness(c, store.home);
	observer.observeOverride = () => ({ ...failed, fault: "safety" });
	host.observeOverride = () => {
		const stop = execute(mcp, observer, "request_recovery", {
			...req,
			request_id: "terminal",
		});
		assert.equal(stop.error, "POLICY_BLOCKED");
		return failed;
	};
	assert.throws(() => ctl.tick(), /CONTROL_PENDING/);
	assert.throws(() => store.tx(() => store.save(stale)), /CONTROL_PENDING/);
	assert.equal(store.operation(earlier.intent_id).status, "rejected");
	assert.equal(store.flow()?.reason, "POLICY_BLOCKED");
	assert.equal(store.flow()?.retryAt, undefined);
	assert.equal(store.flow()?.pending, undefined);
	assert.equal(store.flow()?.starts, 1);
	assert.equal(host.launches.length, 1);
});

test("mismatched host IDs and temporary preflight errors cannot block the current dispatch", (t) => {
	const { c, store, ctl, host, clock } = scenario(t);
	ctl.tick();
	const req = {
		scope: c.scope,
		task_id: "t1",
		dispatch_id: "d1",
		request_id: "mismatch",
	};
	for (const mismatch of [{ task: "other" }, { dispatch: "old" }]) {
		host.observeOverride = () => ({ ...failed, fault: "safety", ...mismatch });
		assert.equal(
			execute(store, host, "request_recovery", req).error,
			"STALE_DISPATCH",
		);
	}
	host.observeOverride = () => {
		throw new Fault("TIMEOUT");
	};
	assert.equal(execute(store, host, "request_recovery", req).error, "TIMEOUT");
	assert.equal(store.flow()?.stage, "developing");
	assert.deepEqual(store.queue(), []);
	host.observeOverride = () => failed;
	ctl.tick();
	clock.time += 15000;
	ctl.tick();
	assert.equal(host.launches[1].retry?.dispatch, "d1");
});

test("stale snapshot cannot restore retryAt cleared by MCP preflight refusal", (t) => {
	const { store, host, ctl, clock, c, reopen } = scenario(t);
	ctl.tick();
	host.observeOverride = () => failed;
	ctl.tick();
	clock.time += 2000;
	const stale = store.flow();
	assert.ok(stale?.retryAt);
	host.observeOverride = () => ({ ...failed, fault: "safety" });
	const refusal = execute(reopen(), host, "request_recovery", {
		scope: c.scope,
		dispatch_id: "d1",
		task_id: "t1",
		request_id: "refusal",
	});
	assert.equal(refusal.error, "POLICY_BLOCKED");
	assert.equal(store.flow()?.retryAt, undefined);
	assert.equal(store.flow()?.retryAfterMs, undefined);
	assert.throws(() => store.tx(() => store.save(stale)), /CONTROL_PENDING/);
	ctl.close();
	const db = reopen();
	const next = new Controller(db, host, clock);
	t.after(() => next.close());
	host.observeOverride = () => failed;
	next.tick();
	clock.time += 70000;
	next.tick();
	assert.equal(db.flow()?.stage, "blocked");
	assert.equal(db.flow()?.retryAt, undefined);
	assert.equal(host.launches.length, 1);
});

test("supervisor rejection receipt carries stage; replay surfaces consistent error", (t) => {
	const { store, host, ctl, clock, c } = scenario(t);
	ctl.tick();
	const p = { ...prompt(c), expires: clock.time + 60000 };
	host.observeOverride = () => ({
		state: "waiting",
		liveness: "live",
		prompt: p,
	});
	const req = {
		scope: c.scope,
		request_id: "queued-approval",
		approval_id: p.id,
		decision: "ALLOW_ONCE",
		dispatch_id: "d1",
	};
	const queued = execute(store, host, "request_approval_decision", req);
	assert.equal(queued.error, null);
	const { intent_id } = z.object({ intent_id: z.string() }).parse(queued.data);
	host.observeOverride = () => ({
		state: "waiting",
		liveness: "live",
		fault: "safety",
	});
	ctl.tick();
	const op = store.operation(intent_id);
	assert.equal(op.status, "rejected");
	assert.equal(op.receipt?.code, "POLICY_BLOCKED");
	assert.equal(op.receipt?.stage, "blocked");
	const replay = execute(store, host, "request_approval_decision", req);
	assert.equal(replay.error, "POLICY_BLOCKED");
	assert.deepEqual(replay.data, op);
});
