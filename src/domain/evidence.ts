import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
	type Attempt,
	type Config,
	commandSchema,
	digest,
	hash,
	id,
	platform,
	requireFact,
	safeText,
	scope,
	sha,
} from "./core.js";
import { canonical } from "../storage/config.js";

// Dedicated small worktrees only. Never follow symlinks or consult project ignore rules.
export function revision(root: string) {
	canonical(root, true);
	const files: [string, number, string][] = [];
	let bytes = 0,
		entries = 0;
	function visit(dir: string, prefix: string) {
		for (const name of readdirSync(dir).sort()) {
			if (!prefix && name === ".git") continue;
			const path = join(dir, name),
				stat = lstatSync(path);
			requireFact(
				++entries <= 20000 && prefix.length < 2048 && !stat.isSymbolicLink(),
				"OUT_OF_SCOPE",
			);
			if (stat.isDirectory()) visit(path, `${prefix}${name}/`);
			else {
				bytes += stat.size;
				requireFact(
					stat.isFile() && stat.nlink === 1 && bytes <= 128 * 1024 * 1024,
					"OUT_OF_SCOPE",
				);
				files.push([
					prefix + name,
					stat.mode & 0o777,
					hash(readFileSync(path)),
				]);
			}
		}
	}
	visit(root, "");
	requireFact(files.length > 0, "MISSING_REVISION");
	return digest(files);
}
const text = safeText.pipe(z.string().max(500));
const defect = z.strictObject({
	severity: z.enum(["low", "medium", "high", "critical"]),
	file: text,
	line: z.int().positive(),
	reproduce: text,
	expected: text,
	actual: text,
});
export const report = z.strictObject({
	scope,
	revision: sha,
	check_id: id,
	task_id: id,
	dispatch_id: id,
	session: id,
	model: id,
	provider: id,
	platform,
	kind: z.enum(["review", "qa"]),
	execution: z.enum(["completed", "failed"]),
	verdict: z.enum(["PASS", "FAIL", "BLOCKED"]),
	artifact: id,
	sha256: sha,
	command: commandSchema,
	exit: z.int(),
	summary: text,
	at: z.iso.datetime(),
	defects: z.array(defect).max(20),
});
export type Report = z.infer<typeof report>;
export function verify(
	c: Config,
	home: string,
	rev: string,
	attempts: Attempt[],
	reports: Report[],
	kind?: "review" | "qa",
) {
	const missing: string[] = [],
		conflicts: string[] = [],
		defects: Report["defects"] = [];
	const checks = c.checks.filter((k) => !kind || k.kind === kind);
	for (const check of checks) {
		const rows = reports.filter((r) => r.check_id === check.id);
		if (!rows.length) {
			missing.push(check.id);
			continue;
		}
		try {
			const r = report.parse(rows[0]);
			const a = attempts.find((x) => x.dispatch === r.dispatch_id);
			requireFact(
				rows.length === 1 &&
					r.revision === rev &&
					digest(r.scope) === digest(c.scope) &&
					r.kind === check.kind &&
					digest(r.command) === digest(check.command) &&
					check.platform === r.platform &&
					r.platform === process.platform,
			);
			requireFact(
				a?.requested.agent === "omp" &&
					a.requested.model === r.model &&
					attempts.some(
						(x) =>
							x.requested.agent === "dsh" &&
							x.ended !== undefined &&
							x.ended <= a.started &&
							x.session &&
							x.actual &&
							!x.failure,
					),
			);
			requireFact(
				a &&
					a.stage === (r.kind === "review" ? "reviewing" : "testing") &&
					a.checkpoint === rev &&
					a.task === r.task_id &&
					a.session === r.session &&
					a.actual?.model === r.model &&
					a.actual.provider === r.provider &&
					a.ended !== undefined &&
					!a.failure &&
					Date.parse(r.at) >= a.started &&
					Date.parse(r.at) <= a.ended,
			);
			requireFact(
				!attempts.some(
					(x) =>
						x !== a &&
						(x.dispatch === a.dispatch ||
							x.session === a.session ||
							(x.task === a.task && !x.failure) ||
							(x.requested.agent === "dsh" && x.actual?.model === r.model)),
				),
			);
			const dir = join(home, "evidence"),
				path = join(dir, r.artifact);
			canonical(dir, true, true);
			canonical(path, false, true);
			const st = lstatSync(path);
			requireFact(
				st.size > 0 &&
					st.size <= 1024 * 1024 &&
					(process.platform === "win32" || !(st.mode & 0o222)),
			);
			const bytes = readFileSync(path);
			requireFact(hash(bytes) === r.sha256);
			const content = JSON.parse(bytes.toString("utf8"));
			const { artifact: _, sha256: __, ...binding } = r;
			requireFact(
				digest(content.binding) === digest(binding) &&
					typeof content.output === "string" &&
					content.output.trim(),
			);
			requireFact(r.execution === "completed" && r.verdict !== "BLOCKED");
			if (r.verdict === "PASS") requireFact(r.exit === 0 && !r.defects.length);
			else {
				requireFact(
					r.defects.length && (r.kind === "review" ? r.exit === 0 : r.exit > 0),
				);
				defects.push(...r.defects);
			}
		} catch {
			conflicts.push(check.id);
		}
	}
	const verdict =
		missing.length || conflicts.length || !checks.length
			? "BLOCKED"
			: defects.length
				? "FAIL"
				: "PASS";
	return { missing, conflicts, defects, verdict } as const;
}
