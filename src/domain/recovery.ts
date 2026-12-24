import type { Observation } from "../adapters/host.js";
import type { Attempt, Config } from "./core.js";
import type { Flow } from "../storage/store.js";

export function classify(o: Observation) {
	if (o.fault === "safety") return "POLICY_BLOCKED";
	if (
		o.fault &&
		["auth", "config", "permission", "environment"].includes(o.fault)
	)
		return "BLOCKED";
	if (o.state === "waiting") return "WAITING";
	if (o.state === "completed") return "COMPLETED";
	if (o.state === "unknown" || o.liveness === "unverifiable") return "UNKNOWN";
	if (o.state === "active") return "ACTIVE";
	if (
		o.state !== "failed" ||
		o.liveness !== "exited" ||
		o.retriesEnded !== true ||
		o.effects !== "none" ||
		!o.fault ||
		![
			"429",
			"502",
			"503",
			"529",
			"timeout",
			"disconnect",
			"exit",
			"quota",
		].includes(o.fault)
	)
		return "UNKNOWN";
	return "FAILED_CONFIRMED";
}
export function retryLimit(
	c: Config,
	f: Flow,
	a: Attempt,
	o: Observation,
	now: number,
) {
	if (
		o.fault === "quota" &&
		(!c.profiles.backup ||
			a.requested.agent !== "dsh" ||
			a.requested.account === c.profiles.backup.account)
	)
		return "QUOTA_EXHAUSTED";
	if (
		a.retries >= c.budget.retries ||
		f.retries >= c.budget.totalRetries ||
		f.starts >= c.budget.starts ||
		now >= f.created + c.budget.seconds * 1000
	)
		return "BUDGET_EXHAUSTED";
	return null;
}
