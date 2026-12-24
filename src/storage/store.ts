import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	type Attempt,
	type Config,
	type Stage,
	type Tool,
	digest,
	inputs,
	requireFact,
} from "../domain/core.js";
import type { Report } from "../domain/evidence.js";

export type Flow = {
	stage: Stage;
	objective: string;
	created: number;
	paused: boolean;
	reason?: string;
	revision?: string;
	baseline?: string;
	starts: number;
	repairs: number;
	retries: number;
	retryAt?: number;
	retryAfterMs?: number;
	reservedAt?: number;
	attempts: Attempt[];
	reports: Report[];
	source: "simulated" | "orca" | "local";
	pending?: string;
	interrupted?: Stage;
};
export type Write =
	| "create_workflow"
	| "control_workflow"
	| "request_approval_decision"
	| "request_recovery";
export type Status =
	"queued" | "running" | "succeeded" | "rejected" | "failed" | "unconfirmed";
export type Intent = {
	intent_id: string;
	status: Status;
	kind: Write | "dispatch" | "approval";
	receipt: string | null;
	payload: string;
};
export type Receipt = {
	source: string;
	code?: string;
	dispatch?: string;
	task?: string;
	approval?: string;
	decision?: string;
	option?: string;
	stage?: Stage;
};

type Preflight = { extra: string } | { blocked: "BLOCKED" | "POLICY_BLOCKED" };

// One owner directory per dedicated Run. The config digest pins the immutable plan across restarts.
export class Store {
	readonly db: DatabaseSync;
	constructor(
		readonly home: string,
		readonly c: Config,
	) {
		this.db = new DatabaseSync(join(home, "state.sqlite"));
		try {
			this.db.exec("PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;");
			this.tx(() => {
				const version = this.db
					.prepare("PRAGMA user_version")
					.get()?.user_version;
				requireFact(version === 0 || version === 1, "SCHEMA_MISMATCH");
				if (!version)
					this.db.exec(`
 CREATE TABLE meta (singleton INTEGER PRIMARY KEY CHECK(singleton=1),config TEXT NOT NULL,flow TEXT,generation INTEGER DEFAULT 0,mode TEXT DEFAULT 'stopped',heartbeat INTEGER);
 CREATE TABLE intents (intent_id TEXT PRIMARY KEY,scope TEXT NOT NULL,request TEXT NOT NULL,summary TEXT NOT NULL,kind TEXT NOT NULL,payload TEXT NOT NULL,status TEXT NOT NULL,receipt TEXT,UNIQUE(scope,request));
 CREATE TABLE attempts (dispatch TEXT PRIMARY KEY,task TEXT NOT NULL,active INTEGER NOT NULL,record TEXT NOT NULL);
 CREATE UNIQUE INDEX one_active ON attempts(task) WHERE active=1;
 CREATE UNIQUE INDEX one_writer ON attempts(active) WHERE active=1;
 CREATE TABLE approvals (id TEXT PRIMARY KEY, dispatch TEXT NOT NULL,action_hash TEXT NOT NULL,expires INTEGER NOT NULL,intent_id TEXT NOT NULL REFERENCES intents);
 CREATE TABLE history (seq INTEGER PRIMARY KEY,at TEXT NOT NULL, event TEXT NOT NULL,reference TEXT NOT NULL);
 PRAGMA user_version=1;`);
				this.db
					.prepare("INSERT OR IGNORE INTO meta(singleton,config) VALUES (1,?)")
					.run(this.key);
				requireFact(
					this.db.prepare("SELECT config FROM meta").get()?.config === this.key,
					"PLAN_CHANGED",
				);
			});
		} catch (error) {
			this.db.close();
			throw error;
		}
	}
	private get key() {
		return digest(this.c);
	}
	tx<T>(f: () => T): T {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const result = f();
			this.db.exec("COMMIT");
			return result;
		} catch (e) {
			this.db.exec("ROLLBACK");
			throw e;
		}
	}
	log(event: string, reference: string) {
		this.db
			.prepare("INSERT INTO history(at,event,reference) VALUES(?,?,?)")
			.run(new Date().toISOString(), event, reference);
	}
	audit() {
		return this.db.prepare("SELECT * FROM history ORDER BY seq").all();
	}
	flow() {
		const row = this.db.prepare("SELECT flow FROM meta").get();
		return row?.flow ? (JSON.parse(String(row.flow)) as Flow) : null;
	}
	save(f: Flow) {
		// MCP may have recorded a terminal observation or pinned the identity
		// after the supervisor read its snapshot. Roll back the stale transition.
		const persisted = this.flow();
		if (persisted?.stage === "blocked") {
			requireFact(
				(f.stage === "blocked" || f.stage === "cancelled") &&
					f.reason === persisted.reason &&
					f.retryAt === undefined &&
					f.retryAfterMs === undefined &&
					!f.pending,
				"CONTROL_PENDING",
			);
		}
		if (persisted?.stage === "cancelled")
			requireFact(f.stage === "cancelled", "CONTROL_PENDING");
		const pinned = persisted?.attempts.at(-1);
		if (pinned?.session && pinned.ended === undefined) {
			const current = f.attempts.find((a) => a.dispatch === pinned.dispatch);
			requireFact(
				current?.session === pinned.session &&
					digest(current.actual) === digest(pinned.actual),
				"CONTROL_PENDING",
			);
		}
		this.db.prepare("UPDATE meta SET flow=?").run(JSON.stringify(f));
		const save = this.db.prepare(
			`INSERT INTO attempts VALUES(?,?,?,?) ON CONFLICT(dispatch) DO UPDATE SET active=excluded.active,record=excluded.record`,
		);
		for (const a of f.attempts)
			save.run(
				a.dispatch,
				a.task,
				Number(a.ended === undefined),
				JSON.stringify(a),
			);
	}
	verifyScope(s: unknown) {
		requireFact(digest(s) === digest(this.c.scope), "OUT_OF_SCOPE");
	}
	operation(id: string) {
		const row = this.db
			.prepare(
				"SELECT intent_id,kind,status,receipt FROM intents WHERE intent_id=?",
			)
			.get(id);
		requireFact(row, "OUT_OF_SCOPE");
		return {
			intent_id: String(row.intent_id),
			kind: String(row.kind),
			status: String(row.status),
			receipt: row.receipt
				? (JSON.parse(String(row.receipt)) as Receipt)
				: null,
		};
	}
	queue() {
		return this.db
			.prepare(
				"SELECT intent_id,status,kind,payload,receipt FROM intents WHERE status='queued' ORDER BY kind NOT IN ('control_workflow','create_workflow'),rowid LIMIT 50",
			)
			.all() as Intent[];
	}
	controlPending() {
		return Boolean(
			this.db
				.prepare(
					"SELECT 1 FROM intents WHERE status='queued' AND kind='control_workflow' LIMIT 1",
				)
				.get(),
		);
	}
	enqueue(
		kind: Intent["kind"],
		payload: unknown,
		request: string,
		summary: string,
		status: Status = "queued",
	) {
		const intent_id = randomUUID();
		this.db
			.prepare("INSERT INTO intents VALUES (?,?,?,?,?,?,?,NULL)")
			.run(
				intent_id,
				digest(this.c.scope),
				request,
				summary,
				kind,
				JSON.stringify(payload),
				status,
			);
		this.log(`${kind}:${status}`, intent_id);
		return intent_id;
	}
	result(intent: string, status: Status, receipt: Receipt) {
		const r = this.db
			.prepare(
				"UPDATE intents SET status=?,receipt=? WHERE intent_id=? AND status IN ('running','queued','unconfirmed')",
			)
			.run(status, JSON.stringify(receipt), intent);
		requireFact(r.changes === 1, "REQUEST_CONFLICT");
		this.log(status, intent);
	}
	submit(kind: Write, raw: unknown, preflight?: (f: Flow) => Preflight) {
		const c = this.c;
		requireFact(c.writes, "AUTH_REQUIRED");
		const payload = inputs[kind].parse(raw);
		if ("scope" in payload) this.verifyScope(payload.scope);
		else
			requireFact(
				payload.project_ref === c.project_ref &&
					payload.allowed_plan_id === c.allowed_plan_id,
				"OUT_OF_SCOPE",
			);
		const summary = digest([kind, payload]);
		return this.tx(() => {
			const prior = this.db
				.prepare(
					"SELECT intent_id,summary FROM intents WHERE scope=? AND request=?",
				)
				.get(digest(c.scope), payload.request_id);
			if (prior) {
				requireFact(prior.summary === summary, "REQUEST_CONFLICT");
				return this.operation(String(prior.intent_id));
			}
			const f = this.flow();
			let extra: string | undefined;
			if ("objective" in payload) {
				requireFact(!f, "RUN_EXISTS");
				this.save({
					stage: "queued",
					created: Date.now(),
					objective: payload.objective,
					paused: false,
					starts: 0,
					repairs: 0,
					retries: 0,
					attempts: [],
					reports: [],
					source: "local",
				});
			} else {
				requireFact(f, "OUT_OF_SCOPE");
				if ("dispatch_id" in payload) {
					const a = f.attempts.at(-1);
					requireFact(
						a &&
							a.dispatch === payload.dispatch_id &&
							a.ended === undefined &&
							(!("task_id" in payload) || payload.task_id === a.task),
						"STALE_DISPATCH",
					);
					requireFact(preflight, "AUTH_REQUIRED");
					const check = preflight(f);
					if ("blocked" in check) {
						// A confirmed refusal is a result, not a transaction failure.
						f.interrupted = f.stage;
						f.stage = "blocked";
						f.reason = check.blocked;
						delete f.retryAt;
						delete f.retryAfterMs;
						this.save(f);
						const ref = this.enqueue(
							kind,
							payload,
							payload.request_id,
							summary,
						);
						const receipt: Receipt = {
							source: f.source,
							code: check.blocked,
							stage: f.stage,
							dispatch: a.dispatch,
							task: a.task,
						};
						const rejected = this.db
							.prepare(`UPDATE intents SET status='rejected',receipt=?
							WHERE status='queued' AND kind IN ('request_recovery','request_approval_decision')
							AND json_extract(payload,'$.dispatch_id')=? RETURNING intent_id`)
							.all(JSON.stringify(receipt), a.dispatch);
						for (const row of rejected)
							this.log("rejected", String(row.intent_id));
						this.log("blocked", check.blocked);
						return this.operation(ref);
					}
					extra = check.extra;
					this.save(f);
				}
			}
			return this.operation(
				this.enqueue(kind, { ...payload, extra }, payload.request_id, summary),
			);
		});
	}
	status() {
		return this.db
			.prepare("SELECT generation,mode,heartbeat FROM meta")
			.get() as { generation: number; mode: string; heartbeat: number | null };
	}
	summary() {
		const f = this.flow();
		if (!f) return null;
		const {
			stage,
			reason,
			paused,
			revision,
			starts,
			repairs,
			retries,
			source,
			retryAt,
			pending,
		} = f;
		return {
			stage,
			reason,
			paused,
			revision,
			starts,
			repairs,
			retries,
			source,
			retryAt,
			pending,
			attempts: f.attempts.map(
				({ dispatch, task, stage, ended, failure, actual, previous }) => ({
					dispatch,
					task,
					stage,
					ended,
					failure,
					actual,
					previous,
				}),
			),
			usage: "unknown",
		};
	}
	close() {
		this.db.close();
	}
}
export function isWrite(tool: Tool): tool is Write {
	return [
		"create_workflow",
		"control_workflow",
		"request_approval_decision",
		"request_recovery",
	].includes(tool);
}
