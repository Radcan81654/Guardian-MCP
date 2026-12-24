import { join } from "node:path";
import { closeSync, openSync } from "node:fs";
import { canonical } from "../storage/config.js";
import { DatabaseSync } from "node:sqlite";
import { Fault, requireFact } from "../domain/core.js";
import type { Store } from "../storage/store.js";

// Keep an OS-backed SQLite writer lock for the entire controller lifetime,
// including external calls. Heartbeat expiry alone never authorizes takeover.
export class Lease {
	private readonly lock: DatabaseSync;
	readonly generation: number;
	private closed = false;
	constructor(private store: Store) {
		const file = join(store.home, "controller.sqlite");
		// Closing a second descriptor for the same file may release POSIX process locks.
		try {
			closeSync(openSync(file, "wx", 0o600));
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
		}
		canonical(file, false, true);
		this.lock = new DatabaseSync(file);
		try {
			this.lock.exec("BEGIN EXCLUSIVE");
		} catch {
			this.lock.close();
			throw new Fault("CONTROLLER_BUSY");
		}
		try {
			this.generation = store.tx(() => {
				const mode = store.status().mode;
				store.db
					.prepare("UPDATE meta SET generation=generation+1,mode=?,heartbeat=?")
					.run(mode === "paused" ? "paused" : "running", Date.now());
				const generation = store.status().generation;
				store.log("acquired", String(generation));
				store.db.exec(
					"UPDATE intents SET status='unconfirmed' WHERE status='running'",
				);
				return generation;
			});
		} catch (e) {
			this.lock.close();
			throw e;
		}
	}
	check() {
		const status = this.store.status();
		requireFact(
			!this.closed && status.generation === this.generation,
			"FENCED",
		);
		return status.mode;
	}
	close() {
		if (this.closed) return;
		this.closed = true;
		try {
			if (this.store.db.isOpen)
				this.store.db
					.prepare(
						"UPDATE meta SET mode='stopped',heartbeat=NULL WHERE generation=?",
					)
					.run(this.generation);
		} finally {
			this.lock.close();
		}
	}
}
