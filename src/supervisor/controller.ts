import { randomUUID } from "node:crypto";
import type { Host, Launch, Observation } from "../adapters/host.js";
import { bindRoute } from "../adapters/profiles/routes.js";
import { finish, plan } from "../application/workflow.js";
import {
	type Attempt,
	digest,
	errorCode,
	evaluate,
	id,
	type Prompt,
	requireFact,
} from "../domain/core.js";
import { revision } from "../domain/evidence.js";
import { classify, retryLimit } from "../domain/recovery.js";
import { load } from "../storage/config.js";
import type { Flow, Intent, Receipt, Store } from "../storage/store.js";
import { Lease } from "./lease.js";

type Action =
	| { kind: "dispatch"; launch: Launch }
	| { kind: "approval"; prompt: Prompt; decision: "ALLOW_ONCE" | "DENY" };
type Clock = { now: () => number; random: () => number };
export class Controller {
	private lease: Lease;
	afterEffect?: () => void;
	constructor(
		readonly store: Store,
		readonly host: Host,
		private clock: Clock = { now: Date.now, random: Math.random },
	) {
		requireFact(store.c.writes, "AUTH_REQUIRED");
		this.lease = new Lease(store);
	}
	close() {
		this.lease.close();
	}
	private persist(f: Flow) {
		this.lease.check();
		this.store.save(f);
		this.store.log(f.stage, f.reason ?? f.revision ?? "local");
	}
	private checkPlan() {
		requireFact(
			digest(load(this.store.home)) === digest(this.store.c),
			"PLAN_CHANGED",
		);
	}
	private block(f: Flow, reason: string) {
		f.interrupted = f.stage;
		f.stage = "blocked";
		f.reason = reason;
		delete f.retryAt;
		delete f.retryAfterMs;
	}
	private controls(f: Flow) {
		const db = this.store;
		for (const i of db.queue()) {
			if (i.kind === "control_workflow") {
				const { action } = JSON.parse(i.payload);
				if (action === "cancel" && f.stage !== "accepted") {
					f.interrupted = f.stage;
					f.stage = "cancelled";
					delete f.retryAt;
					delete f.retryAfterMs;
					db.db
						.prepare(
							"UPDATE intents SET status='rejected',receipt=? WHERE status='queued' AND kind IN ('request_recovery','request_approval_decision')",
						)
						.run(JSON.stringify({ source: "local", code: "CANCELLED" }));
				} else if (action !== "cancel") f.paused = action === "pause";
			} else if (i.kind !== "create_workflow") continue;
			db.result(i.intent_id, "succeeded", {
				source: "local",
				stage: f.stage,
				code: i.kind === "create_workflow" ? "REGISTERED" : "CONTROL_RECORDED",
			});
		}
		db.save(f);
	}
	private observeCurrent(a: Attempt) {
		const observation = this.host.observe(a);
		requireFact(
			observation.dispatch === a.dispatch && observation.task === a.task,
			"STALE_DISPATCH",
		);
		const status = classify(observation);
		if (status === "BLOCKED" || status === "POLICY_BLOCKED")
			requireFact(false, status);
		return { observation, status };
	}
	private inspect(f: Flow, a: Attempt): Action | undefined {
		const {
			store: { c },
			clock,
		} = this;
		const { observation: o, status } = this.observeCurrent(a);
		f.reason = status;
		if (
			status === "ACTIVE" ||
			status === "UNKNOWN" ||
			(status === "WAITING" && (!o.prompt || o.liveness !== "live"))
		) {
			if (o.session || o.actual) bindRoute(a, o.session, o.actual, f.attempts);
			return;
		}
		bindRoute(a, o.session, o.actual, f.attempts);
		if (status === "COMPLETED") {
			// Publish the transition only once freezing and evidence verification both finish.
			const next = structuredClone(f);
			delete next.reason;
			delete next.retryAt;
			delete next.retryAfterMs;
			const active = next.attempts.at(-1);
			requireFact(active);
			finish(c, this.store.home, next, active, o, clock.now());
			Object.assign(f, next);
			f.reason = next.reason;
			delete f.retryAt;
			delete f.retryAfterMs;
			return;
		}
		if (status === "WAITING") {
			const p = o.prompt;
			requireFact(p);
			const decision = evaluate(c, a, p, clock.now());
			if (
				decision === "ASK_OWNER" ||
				decision === "IGNORE" ||
				c.policy.mode !== "execute"
			)
				return;
			if (
				this.store.db.prepare("SELECT id FROM approvals WHERE id=?").get(p.id)
			)
				return;
			return { kind: "approval", prompt: p, decision };
		}
		return this.recover(f, a, o);
	}
	private recover(f: Flow, a: Attempt, o: Observation): Action | undefined {
		const {
				clock,
				store: { c },
			} = this,
			now = clock.now();
		requireFact(revision(c.root) === a.checkpoint, "SIDE_EFFECT_UNKNOWN");
		const limit = retryLimit(c, f, a, o, now);
		if (limit) {
			this.block(f, limit);
			return;
		}
		const delay = o.retryAfterMs ?? 0;
		requireFact(Number.isSafeInteger(delay) && delay >= 0, "SCHEMA_MISMATCH");
		f.retryAt ??=
			now +
			Math.max(
				delay,
				(a.retries === 0 ? 15000 : 60000) + Math.floor(clock.random() * 1500),
			);
		if (delay > (f.retryAfterMs ?? 0))
			f.retryAt = Math.max(f.retryAt, now + delay);
		f.retryAfterMs = Math.max(delay, f.retryAfterMs ?? 0);
		if (f.retryAt >= f.created + c.budget.seconds * 1000) {
			this.block(f, "BUDGET_EXHAUSTED");
			return;
		}
		if (now < f.retryAt) return;
		const launch = plan(c, f);
		launch.profile =
			o.fault === "quota" && c.profiles.backup
				? c.profiles.backup
				: a.requested;
		launch.retry = { dispatch: a.dispatch, task: a.task };
		return { kind: "dispatch", launch };
	}
	private reserve(f: Flow, action: Action, requests: Intent[]) {
		const db = this.store,
			now = this.clock.now();
		if (action.kind === "dispatch")
			action.launch.known = [...new Set(f.attempts.map((a) => a.task))];
		return db.tx(() => {
			requireFact(
				this.lease.check() === "running" && !db.controlPending(),
				"CONTROL_PENDING",
			);
			requireFact(
				now < f.created + db.c.budget.seconds * 1000,
				"BUDGET_EXHAUSTED",
			);
			const summary = digest(action);
			const matching = requests.find((i) => {
				const p = JSON.parse(i.payload);
				return action.kind === "approval"
					? i.kind === "request_approval_decision" &&
							p.approval_id === action.prompt.id &&
							p.decision === action.decision &&
							p.extra === digest(action.prompt)
					: i.kind === "request_recovery" &&
							p.dispatch_id === action.launch.retry?.dispatch &&
							p.extra === digest([p.dispatch_id, action.launch.checkpoint]);
			});
			const ref =
				matching?.intent_id ??
				db.enqueue(
					action.kind,
					action,
					`@${action.kind}:${randomUUID()}`,
					summary,
					"running",
				);
			if (matching)
				requireFact(
					db.db
						.prepare(
							"UPDATE intents SET status='running',payload=? WHERE intent_id=? AND status='queued'",
						)
						.run(JSON.stringify(action), ref).changes === 1,
					"CONTROL_PENDING",
				);
			if (action.kind === "approval") {
				const p = action.prompt;
				db.db
					.prepare("INSERT INTO approvals VALUES(?,?,?,?,?)")
					.run(p.id, p.dispatch, digest(p), p.expires, ref);
			} else {
				requireFact(f.starts < db.c.budget.starts, "BUDGET_EXHAUSTED");
				f.starts++;
				if (action.launch.retry) f.retries++;
			}
			f.pending = ref;
			f.reservedAt = now;
			f.reason = "UNCONFIRMED";
			this.persist(f);
			return ref;
		});
	}
	private commit(f: Flow, action: Action, r: Receipt) {
		const ref = f.pending;
		requireFact(ref && r.source === this.host.source, "UNCONFIRMED");
		const now = this.clock.now();
		if (action.kind === "dispatch") {
			const { launch } = action,
				prev = f.attempts.at(-1);
			requireFact(
				r.dispatch &&
					r.task &&
					id.safeParse(r.dispatch).success &&
					id.safeParse(r.task).success &&
					!f.attempts.some((a) => a.dispatch === r.dispatch),
				"UNCONFIRMED",
			);
			if (launch.retry) {
				requireFact(
					prev &&
						prev.dispatch === launch.retry.dispatch &&
						r.task === prev.task,
					"UNCONFIRMED",
				);
				prev.ended = now;
				prev.failure = "FAILED_CONFIRMED";
			} else
				requireFact(!f.attempts.some((a) => a.task === r.task), "UNCONFIRMED");
			if (f.stage !== "cancelled") f.stage = launch.stage;
			delete f.retryAt;
			delete f.retryAfterMs;
			requireFact(f.reservedAt !== undefined, "UNCONFIRMED");
			f.attempts.push({
				stage: launch.stage,
				requested: launch.profile,
				checkpoint: launch.checkpoint,
				previous: launch.retry?.dispatch,
				started: f.reservedAt,
				dispatch: r.dispatch,
				task: r.task,
				session: null,
				actual: null,
				retries: launch.retry && prev ? prev.retries + 1 : 0,
			});
		} else
			requireFact(
				r.approval === action.prompt.id &&
					r.dispatch === action.prompt.dispatch &&
					r.decision === action.decision &&
					r.option === action.prompt.once[action.decision],
				"UNCONFIRMED",
			);
		delete f.pending;
		delete f.reservedAt;
		delete f.reason;
		this.store.result(ref, "succeeded", r);
		this.persist(f);
	}
	reconcile() {
		const db = this.store,
			f = db.flow();
		this.lease.check();
		if (!f?.pending) return false;
		const ref = f.pending;
		requireFact(f.source === this.host.source, "OUT_OF_SCOPE");
		const row = db.db
			.prepare("SELECT payload FROM intents WHERE intent_id=?")
			.get(ref);
		requireFact(row, "UNCONFIRMED");
		const receipt = this.host.reconcile(ref);
		if (receipt)
			db.tx(() => this.commit(f, JSON.parse(String(row.payload)), receipt));
		return Boolean(receipt);
	}
	private effect(f: Flow, action: Action, ref: string) {
		let r: Receipt;
		let attempted = false;
		const guard = () => {
			this.checkPlan();
			requireFact(
				this.lease.check() === "running" && !this.store.controlPending(),
				"CONTROL_PENDING",
			);
			requireFact(
				this.clock.now() < f.created + this.store.c.budget.seconds * 1000,
				"BUDGET_EXHAUSTED",
			);
			if (action.kind === "approval")
				requireFact(
					this.clock.now() <
						Math.min(action.prompt.expires, this.store.c.policy.until),
					"STALE_DISPATCH",
				);
			attempted = true;
		};
		try {
			this.checkPlan();
			requireFact(this.lease.check() === "running", "CONTROL_PENDING");
			if (action.kind === "approval") {
				const a = f.attempts.at(-1);
				requireFact(a);
				const { observation: live, status } = this.observeCurrent(a);
				requireFact(
					status === "WAITING" &&
						live.liveness === "live" &&
						live.session === a.session &&
						digest(live.actual) === digest(a.actual) &&
						live.prompt &&
						digest(live.prompt) === digest(action.prompt) &&
						evaluate(this.store.c, a, live.prompt, this.clock.now()) ===
							action.decision,
					"STALE_DISPATCH",
				);
				if (!this.host.guardsWrites) guard();
				r = this.host.answer(live.prompt, action.decision, guard);
			} else {
				const { launch } = action;
				if (launch.retry) {
					const a = f.attempts.at(-1);
					requireFact(a);
					const { observation: current, status } = this.observeCurrent(a);
					requireFact(
						status === "FAILED_CONFIRMED" &&
							current.session === a.session &&
							digest(current.actual) === digest(a.actual) &&
							revision(this.store.c.root) === launch.checkpoint,
						"UNCONFIRMED",
					);
					const delay = current.retryAfterMs ?? 0;
					requireFact(
						Number.isSafeInteger(delay) && delay >= 0,
						"SCHEMA_MISMATCH",
					);
					if (delay > (f.retryAfterMs ?? 0)) {
						f.retryAfterMs = delay;
						f.retryAt = this.clock.now() + delay;
						requireFact(false, "RETRY_DEFERRED");
					}
					const reason = retryLimit(
						this.store.c,
						{ ...f, retries: f.retries - 1, starts: f.starts - 1 },
						a,
						current,
						this.clock.now(),
					);
					if (reason) requireFact(false, reason);
					const selected =
						current.fault === "quota"
							? this.store.c.profiles.backup
							: a.requested;
					requireFact(
						selected && digest(selected) === digest(launch.profile),
						"MODEL_UNVERIFIED",
					);
				}
				if (!this.host.guardsWrites) guard();
				r = { source: this.host.source, ...this.host.start(launch, guard) };
			}
			requireFact(attempted, "UNCONFIRMED");
		} catch (e) {
			if (!attempted) {
				const code = errorCode(e);
				this.store.tx(() => {
					delete f.pending;
					delete f.reservedAt;
					f.reason = code;
					if (action.kind === "dispatch") {
						f.starts--;
						if (action.launch.retry) f.retries--;
					}
					// Before the mutation boundary a transient read failure is not
					// an unknown write. Re-observe the same attempt after backoff.
					const passive = [
						"TIMEOUT",
						"UNCONFIRMED",
						"requires_coordinator",
						"CONTROL_PENDING",
					].includes(code);
					if (passive && action.kind === "approval")
						this.store.db
							.prepare("DELETE FROM approvals WHERE intent_id=?")
							.run(ref);
					if (!passive && !["STALE_DISPATCH", "RETRY_DEFERRED"].includes(code))
						this.block(f, code);
					this.store.result(ref, "rejected", {
						source: "local",
						code,
						stage: f.stage,
					});
					this.persist(f);
				});
				return;
			}
			this.store.tx(() =>
				this.store.result(ref, "unconfirmed", {
					source: this.host.source,
					code: errorCode(e),
				}),
			);
			return;
		}
		this.afterEffect?.();
		this.store.tx(() => this.commit(f, action, r));
	}
	tick() {
		const db = this.store,
			mode = this.lease.check();
		db.db.prepare("UPDATE meta SET heartbeat=?").run(Date.now());
		if (mode !== "running") return false;
		this.checkPlan();
		const f = db.flow();
		if (!f) return false;
		// Normalize blocked/cancelled flows from pre-G databases that may carry
		// retryAt/retryAfterMs, preventing CONTROL_PENDING on first save.
		if (f.stage === "blocked" || f.stage === "cancelled") {
			delete f.retryAt;
			delete f.retryAfterMs;
		}
		requireFact(
			f.source === "local" || f.source === this.host.source,
			"OUT_OF_SCOPE",
		);
		db.tx(() => this.controls(f));
		if (f.pending) return this.reconcile();
		if (f.paused || ["blocked", "accepted", "cancelled"].includes(f.stage))
			return false;
		if (!db.c.dispatch) {
			f.reason = "requires_coordinator";
			db.tx(() => this.persist(f));
			return false;
		}
		const requests = db.queue().filter((i) => i.kind.startsWith("request_"));
		let action: Action | undefined;
		try {
			this.host.ready();
			f.source = this.host.source;
			requireFact(
				this.clock.now() < f.created + db.c.budget.seconds * 1000,
				"BUDGET_EXHAUSTED",
			);
			const a = f.attempts.at(-1);
			if (a && a.ended === undefined) action = this.inspect(f, a);
			else {
				requireFact(f.starts < db.c.budget.starts, "BUDGET_EXHAUSTED");
				action = { kind: "dispatch", launch: plan(db.c, f) };
			}
		} catch (e) {
			const reason = errorCode(e);
			if (["TIMEOUT", "UNCONFIRMED", "requires_coordinator"].includes(reason))
				f.reason = reason;
			else this.block(f, reason);
		}
		if (action) {
			let ref: string;
			try {
				ref = this.reserve(f, action, requests);
			} catch (e) {
				if (errorCode(e) !== "BUDGET_EXHAUSTED") throw e;
				this.block(f, "BUDGET_EXHAUSTED");
				db.tx(() => this.persist(f));
				return false;
			}
			this.effect(f, action, ref);
		} else db.tx(() => this.persist(f));
		db.tx(() => {
			for (const i of requests) {
				if (db.operation(i.intent_id).status !== "queued") continue;
				if (
					i.kind === "request_recovery" &&
					f.retryAt &&
					!action &&
					f.reason === "FAILED_CONFIRMED"
				)
					continue;
				db.result(i.intent_id, "rejected", {
					source: "local",
					code: f.reason ?? "STALE_DISPATCH",
					stage: f.stage,
				});
			}
		});
		return Boolean(action) || !f.reason;
	}
}
