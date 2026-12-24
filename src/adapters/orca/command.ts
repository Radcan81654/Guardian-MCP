import { spawnSync } from "node:child_process";
import { dirname, delimiter } from "node:path";
import { z } from "zod";
import { type Config, Fault, requireFact } from "../../domain/core.js";

export function decode(output: Buffer) {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(output).trim();
	} catch {
		throw new Fault("SCHEMA_MISMATCH");
	}
}
export function invoke(
	c: Config,
	args: string[],
	input?: string,
	timeout = 15000,
) {
	const env: NodeJS.ProcessEnv = {
		PATH: [
			dirname(process.execPath),
			...(process.platform === "win32"
				? ["C:\\Windows\\System32"]
				: ["/usr/bin", "/bin", "/opt/homebrew/bin", "/usr/local/bin"]),
		].join(delimiter),
	};
	for (const key of [
		"HOME",
		"USERPROFILE",
		"LOCALAPPDATA",
		"APPDATA",
		"SystemRoot",
		"TMPDIR",
		"TEMP",
		"TMP",
		"LANG",
	])
		if (process.env[key]) env[key] = process.env[key];
	const output = spawnSync(c.orca, args, {
		cwd: c.root,
		env,
		timeout,
		input,
		shell: false,
		windowsHide: true,
		maxBuffer: 1024 * 1024,
		killSignal: "SIGKILL",
	});
	if (output.error) {
		const code = (output.error as NodeJS.ErrnoException).code;
		throw new Fault(
			code === "ETIMEDOUT"
				? "TIMEOUT"
				: code === "ENOBUFS"
					? "TRUNCATED"
					: "UNSUPPORTED",
		);
	}
	requireFact(output.status === 0, "UNCONFIRMED");
	return decode(output.stdout);
}
export function json(c: Config, args: string[], input?: string) {
	const raw = invoke(c, [...args, "--environment", "local", "--json"], input);
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new Fault("SCHEMA_MISMATCH");
	}
	const envelope = z
		.object({ ok: z.literal(true), result: z.record(z.string(), z.unknown()) })
		.parse(value);
	return envelope.result;
}
