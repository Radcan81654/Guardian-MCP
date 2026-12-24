import test from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fixture } from "../support.js";
import { Controller } from "../../src/supervisor/controller.js";
import { Orca } from "../../src/adapters/orca/index.js";

for (const crash of [true, false])
	test(`MCP disconnect, supervisor contention, process death=${crash}`, {
		timeout: 15000,
	}, async (t) => {
		const { home, create, store, c } = fixture(t, true, true);
		const run = async () => {
			const p = fork("dist/tests/integration/runner.js", [home]);
			t.after(() => {
				if (p.connected) p.kill();
			});
			const ready = await Promise.race([once(p, "message"), once(p, "exit")]);
			assert.equal(ready[0], "ready");
			return p;
		};
		let worker = await run();
		assert.throws(() => new Controller(store, new Orca(c)), /CONTROLLER_BUSY/);
		const client = new Client({ name: "lifecycle", version: "1" });
		await client.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: ["dist/src/cli/main.js", "serve", home],
			}),
		);
		const response = await client.callTool({
			name: "create_workflow",
			arguments: create,
		});
		assert.equal(response.isError, false);
		await client.close();
		if (crash) {
			const exit = once(worker, "exit");
			worker.send("crash");
			assert.equal((await exit)[0], 70);
			worker = await run();
			worker.send("tick");
			const [value] = await once(worker, "message");
			assert.equal(value.launches, 0);
			const pending = store.flow()?.pending;
			assert.ok(pending);
			assert.equal(store.operation(pending).status, "unconfirmed");
		} else {
			for (let n = 0; n < 10; n++) {
				worker.send("tick");
				await once(worker, "message");
			}
			assert.equal(store.flow()?.stage, "accepted");
			assert.equal(store.flow()?.source, "simulated");
			assert.equal(store.flow()?.starts, 5);
		}
		const exit = once(worker, "exit");
		worker.send("stop");
		assert.equal((await exit)[0], 0);
		assert.equal(store.status().mode, "stopped");
	});
