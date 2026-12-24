import { Store } from "../../src/storage/store.js";
import { load } from "../../src/storage/config.js";
import { Controller } from "../../src/supervisor/controller.js";
import { Harness } from "../harness.js";

const home = process.argv[2],
	db = new Store(home, load(home)),
	host = new Harness(db.c, home);
const ctl = new Controller(db, host);
process.on("message", (message) => {
	if (message === "stop") {
		ctl.close();
		db.close();
		process.disconnect();
		return;
	}
	if (message === "crash") ctl.afterEffect = () => process.exit(70);
	ctl.tick();
	process.send?.({ launches: host.launches.length, stage: db.flow()?.stage });
});
process.send?.("ready");
