import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fixture } from "../support.js";

for (const writable of [true, false])
	test(`stdio SDK initialize, scope and write isolation: ${writable}`, async (t) => {
		const { home, c, create, store } = fixture(t, writable);
		const client = new Client({ name: "contract", version: "1" });
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: ["dist/src/cli/main.js", "serve", home],
			stderr: "pipe",
		});
		const errors: Error[] = [];
		client.onerror = (e) => errors.push(e);
		await client.connect(transport);
		try {
			const tools = (await client.listTools()).tools;
			assert.equal(tools.length, writable ? 11 : 7);
			const call = async (name: string, args: Record<string, unknown>) => {
				const res = await client.callTool({ name, arguments: args });
				return res.structuredContent as {
					error: string | null;
					data: { intent_id: string; status: string };
				};
			};
			assert.equal(
				(await call("get_run_snapshot", { scope: c.scope })).error,
				null,
			);
			assert.equal(
				(
					await call("get_run_snapshot", {
						scope: { ...c.scope, workspace_id: "elsewhere" },
					})
				).error,
				"OUT_OF_SCOPE",
			);
			assert.ok(
				(await call("create_workflow", { ...create, authorized: true })).error,
			);
			const result = await call("create_workflow", create);
			if (writable) {
				assert.equal(result.data.status, "queued");
				assert.equal(
					(
						await call("get_operation", {
							scope: c.scope,
							intent_id: result.data.intent_id,
						})
					).data.status,
					"queued",
				);
			} else {
				assert.equal(result.error, "AUTH_REQUIRED");
				assert.equal(store.flow(), null);
			}
			assert.deepEqual(errors, []);
		} finally {
			await client.close();
		}
	});
