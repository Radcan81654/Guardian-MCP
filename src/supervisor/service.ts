import { setTimeout as delay } from "node:timers/promises";
import type { Host } from "../adapters/host.js";
import { errorCode, requireFact } from "../domain/core.js";
import type { Store } from "../storage/store.js";
import { Controller } from "./controller.js";

export async function supervise(db: Store, host: Host) {
	host.capabilities();
	if (db.c.dispatch) host.ready();
	const controller = new Controller(db, host);
	let stopped = false,
		backoff = 1;
	const quit = () => {
		stopped = true;
	};
	process.once("SIGTERM", quit);
	process.once("SIGINT", quit);
	try {
		while (!stopped && db.status().mode !== "stopping") {
			try {
				const active = controller.tick();
				backoff = active ? 1 : Math.min(backoff * 2, 8);
			} catch (e) {
				const code = errorCode(e);
				if (!["TIMEOUT", "UNCONFIRMED", "CONTROL_PENDING"].includes(code))
					throw e;
				db.log("passive", code);
				backoff = Math.min(8, backoff * 2);
			}
			const next = Date.now() + db.c.pollSeconds * backoff * 1000;
			const mode = db.status().mode;
			while (
				!stopped &&
				Date.now() < next &&
				mode !== "stopping" &&
				db.status().mode === mode
			) {
				await delay(500);
				if (
					db
						.queue()
						.some(
							(i) =>
								i.kind === "control_workflow" || i.kind === "create_workflow",
						)
				)
					break;
			}
		}
	} finally {
		controller.close();
		process.off("SIGTERM", quit);
		process.off("SIGINT", quit);
	}
}
export function command(db: Store, mode: "running" | "paused" | "stopping") {
	requireFact(db.c.writes, "AUTH_REQUIRED");
	return db.tx(() => {
		const current = db.status();
		requireFact(["running", "paused"].includes(current.mode), "NOT_RUNNING");
		db.db.prepare("UPDATE meta SET mode=?").run(mode);
		db.log("supervisor", mode);
		return db.status();
	});
}
