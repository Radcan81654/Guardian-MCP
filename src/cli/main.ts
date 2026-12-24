import { Orca } from "../adapters/orca/index.js";
import { profiles } from "../adapters/profiles/routes.js";
import { errorCode, requireFact } from "../domain/core.js";
import { load } from "../storage/config.js";
import { Store } from "../storage/store.js";
import { serve } from "../mcp/server.js";
import { Controller } from "../supervisor/controller.js";
import { command as signal, supervise } from "../supervisor/service.js";

if (process.platform !== "win32") process.umask(0o077);
const args = process.argv.slice(2);
async function main() {
	const home = args.pop();
	requireFact(home);
	const command = args.join(" "),
		c = load(home),
		host = new Orca(c);
	if (command === "config validate")
		return { valid: true, writes: c.writes, dispatch: c.dispatch };
	if (command === "doctor") return host.capabilities();
	if (command === "profiles") return profiles(c);
	const db = new Store(home, c);
	if (command === "serve") return serve(db, host);
	try {
		switch (command) {
			case "run status":
				return { scope: c.scope, workflow: db.summary() };
			case "audit export":
				return db.audit();
			case "supervisor status":
				return db.status();
			case "supervisor start":
				await supervise(db, host);
				return db.status();
			case "supervisor pause":
				return signal(db, "paused");
			case "supervisor resume":
				return signal(db, "running");
			case "supervisor stop":
				return signal(db, "stopping");
			case "reconcile": {
				const ctl = new Controller(db, host);
				try {
					return { confirmed: ctl.reconcile(), workflow: db.summary() };
				} finally {
					ctl.close();
				}
			}
			default:
				requireFact(false, "INVALID_INPUT");
		}
	} finally {
		db.close();
	}
}
try {
	const result = await main();
	if (result !== undefined) console.log(JSON.stringify(result));
} catch (e) {
	console.error(JSON.stringify({ error: errorCode(e) }));
	process.exitCode = 1;
}
