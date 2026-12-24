import type { Attempt, Profile, Prompt, Stage } from "../domain/core.js";
import type { Report } from "../domain/evidence.js";
import type { Receipt } from "../storage/store.js";

export type Observation = {
	dispatch: string;
	task: string;
	session: string | null;
	actual: Attempt["actual"];
	state: "active" | "waiting" | "unknown" | "failed" | "completed";
	liveness: "live" | "exited" | "unverifiable";
	lastActivity: number | null;
	prompt?: Prompt;
	fault?:
		| "429"
		| "quota"
		| "502"
		| "503"
		| "529"
		| "disconnect"
		| "timeout"
		| "auth"
		| "config"
		| "permission"
		| "safety"
		| "environment"
		| "exit";
	retriesEnded?: boolean;
	effects?: "none" | "unknown";
	retryAfterMs?: number;
	reports?: Report[];
};
export type Launch = {
	stage: Stage;
	profile: Profile;
	spec: string;
	checkpoint: string;
	retry?: { dispatch: string; task: string };
	known?: string[];
};
export interface Host {
	source: "orca" | "simulated";
	// True only when the adapter invokes the guard immediately before every external mutation.
	readonly guardsWrites?: boolean;
	capabilities(): unknown;
	ready(): void;
	snapshot?(): unknown;
	observe(a: Attempt): Observation;
	start(plan: Launch, guard: () => void): { dispatch: string; task: string };
	answer(
		p: Prompt,
		decision: "ALLOW_ONCE" | "DENY",
		guard: () => void,
	): Receipt;
	reconcile(id: string): Receipt | null;
}
