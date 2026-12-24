import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { owner } from "../src/domain/core.js";

// Opt-in read-only Orca probe; no native Run creation, prompts, inbox or worker launches.
const home = realpathSync(mkdtempSync(join(tmpdir(), "guardian-live-")));
const entry = resolve("dist/src/cli/main.js");
function run(command: string) {
	const r = spawnSync(process.execPath, [entry, ...command.split(" "), home], {
		encoding: "utf8",
		timeout: 60000,
	});
	assert.equal(r.status, 0, r.stderr);
	return JSON.parse(r.stdout);
}
async function waitFor(ready: () => boolean) {
	const end = Date.now() + 30000;
	while (!ready()) {
		assert.ok(Date.now() < end, "supervisor deadline");
		await delay(100);
	}
}
async function probe() {
	const c = owner.parse(
		JSON.parse(readFileSync("examples/owner.json", "utf8")),
	);
	c.orca = process.argv[2];
	c.root = realpathSync(process.cwd());
	c.scope.workspace_id = `${c.scope.repo_id}::${c.root}`;
	c.writes = true;
	assert.equal(c.dispatch, false);
	writeFileSync(join(home, "owner.json"), JSON.stringify(c), { mode: 0o600 });
	console.log(run("config validate"), run("doctor"), run("profiles"));
	const child = spawn(process.execPath, [entry, "supervisor", "start", home], {
		stdio: ["ignore", "ignore", "inherit"],
	});
	const exit = once(child, "exit");
	try {
		await waitFor(() => run("supervisor status").mode === "running");
		assert.equal(run("supervisor pause").mode, "paused");
		const client = new Client({ name: "local-live", version: "1" });
		await client.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: [entry, "serve", home],
			}),
		);
		try {
			assert.equal((await client.listTools()).tools.length, 11);
			const result = await client.callTool({
				name: "create_workflow",
				arguments: {
					project_ref: c.project_ref,
					allowed_plan_id: c.allowed_plan_id,
					request_id: "live",
					objective: "local registration only",
				},
			});
			assert.equal(result.isError, false);
		} finally {
			await client.close();
		}
		assert.equal(run("supervisor resume").mode, "running");
		await waitFor(
			() => run("run status").workflow?.reason === "requires_coordinator",
		);
		const workflow = run("run status").workflow;
		assert.equal(workflow.starts, 0);
		console.log({
			stage: workflow.stage,
			reason: workflow.reason,
			starts: workflow.starts,
		});
		assert.equal(run("supervisor stop").mode, "stopping");
		assert.equal((await exit)[0], 0);
		assert.equal(run("supervisor status").mode, "stopped");
		assert.equal(run("reconcile").confirmed, false);
		assert.ok(
			run("audit export").some(
				(row: { event: string }) => row.event === "succeeded",
			),
		);
		console.log(
			"MCP disconnected; local supervisor registered the intent and stopped; no dispatch",
		);
	} finally {
		if (child.exitCode === null) {
			child.kill("SIGTERM");
			await exit;
		}
	}
}
try {
	await probe();
} finally {
	rmSync(home, { recursive: true, force: true });
}
