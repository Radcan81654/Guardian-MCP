import { z } from "zod";
import { type Config, id, requireFact } from "../../domain/core.js";
import { json } from "./command.js";

export function tasks(c: Config) {
	const { run_id } = c.scope;
	const page = z
		.object({
			runId: id,
			legacyReadOnly: z.literal(false).optional(),
			count: z.int().nonnegative(),
			tasks: z.array(
				z.object({
					id,
					status: z.enum([
						"pending",
						"ready",
						"dispatched",
						"completed",
						"failed",
						"blocked",
					]),
					dispatch_id: id.nullish(),
				}),
			),
		})
		.parse(json(c, ["orchestration", "task-list", "--run", run_id, "--full"]));
	requireFact(page.runId === run_id, "OUT_OF_SCOPE");
	requireFact(
		page.count === page.tasks.length &&
			new Set(page.tasks.map((t) => t.id)).size === page.count,
		"SCHEMA_MISMATCH",
	);
	return page.tasks;
}
