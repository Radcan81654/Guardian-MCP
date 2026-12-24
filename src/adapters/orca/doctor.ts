import { z } from "zod";
import { type Config, requireFact } from "../../domain/core.js";
import { invoke, json } from "./command.js";

export function environment(c: Config) {
	const status = z
		.object({
			app: z.object({ running: z.boolean() }),
			runtime: z.object({
				appVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
				reachable: z.boolean(),
				capabilities: z.array(z.string()),
			}),
		})
		.parse(json(c, ["status"]));
	requireFact(status.app.running && status.runtime.reachable, "UNSUPPORTED");
	const { worktree: w } = z
		.object({
			worktree: z.object({
				path: z.string(),
				hostId: z.string(),
				repoId: z.string(),
				id: z.string(),
				projectId: z.string(),
				environment: z.object({ id: z.string() }),
			}),
		})
		.parse(json(c, ["worktree", "current"]));
	const s = c.scope,
		match =
			w.hostId === s.host_id &&
			w.environment.id === "local" &&
			w.projectId === s.project_id &&
			w.id === s.workspace_id &&
			w.repoId === s.repo_id &&
			w.path === c.root;
	return { match, runtime: status.runtime };
}
export function doctor(c: Config) {
	const version = invoke(c, ["--version"]);
	requireFact(/^\d+\.\d+\.\d+$/.test(version), "SCHEMA_MISMATCH");
	const { runtime, match } = environment(c);
	const { agents } = z
		.object({ agents: z.array(z.object({ id: z.string() })) })
		.parse(json(c, ["agent", "installed"]));
	return {
		platform: process.platform,
		arch: process.arch,
		node: process.version,
		cli: version,
		runtime: runtime.appVersion,
		workspace_match: match,
		installed: ["dsh", "omp"].filter((agent) =>
			agents.some((a) => a.id === agent),
		),
		launch_preferences: runtime.capabilities.includes(
			"orchestration.worker-launch-preferences.v1",
		),
		actual_models: "unknown",
		coordinator: "requires_coordinator",
		native_prompt: "UNSUPPORTED",
		usage: "unknown",
		evidence: ["--version", "status", "worktree current", "agent installed"],
	};
}
