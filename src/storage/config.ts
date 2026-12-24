import {
	accessSync,
	constants,
	existsSync,
	lstatSync,
	readFileSync,
	realpathSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { owner, requireFact } from "../domain/core.js";

export function canonical(path: string, dir: boolean, owned = false) {
	requireFact(
		isAbsolute(path) &&
			resolve(path) === path &&
			realpathSync.native(path) === path,
		"OUT_OF_SCOPE",
	);
	const st = lstatSync(path);
	requireFact(
		dir ? st.isDirectory() : st.isFile() && st.nlink === 1,
		"OUT_OF_SCOPE",
	);
	if (!owned) return;
	if (process.platform === "win32") {
		requireFact(
			/^[A-Za-z]:\\/.test(path) && !path.slice(2).includes(":"),
			"OUT_OF_SCOPE",
		);
		const script = `$ErrorActionPreference='Stop';$a=Get-Acl -LiteralPath $env:GUARDIAN_CHECK; $u=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $u){exit 1}; foreach($r in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Value -notin @($u,'S-1-5-18','S-1-5-32-544')){exit 1}}`;
		execFileSync(
			"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
			["-NoProfile", "-NonInteractive", "-Command", script],
			{
				env: { SystemRoot: "C:\\Windows", GUARDIAN_CHECK: path },
				timeout: 5000,
				stdio: "ignore",
				shell: false,
			},
		);
	} else
		requireFact(
			st.uid === process.getuid?.() && (st.mode & 0o077) === 0,
			"AUTH_REQUIRED",
		);
}
function outside(a: string, b: string) {
	const r = relative(a, b);
	return r === ".." || r.startsWith(`..${sep}`) || isAbsolute(r);
}
export function load(home: string) {
	canonical(home, true, true);
	const path = join(home, "owner.json");
	canonical(path, false, true);
	const c = owner.parse(
		JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")),
	);
	canonical(c.root, true);
	requireFact(
		outside(home, c.root) &&
			outside(c.root, home) &&
			c.scope.workspace_id === `${c.scope.repo_id}::${c.root}`,
		"OUT_OF_SCOPE",
	);
	requireFact(
		isAbsolute(c.orca) &&
			resolve(c.orca) === c.orca &&
			!/\.(cmd|bat|ps1)$/i.test(c.orca) &&
			(process.platform !== "win32" || /\.exe$/i.test(c.orca)),
		"UNSUPPORTED",
	);
	accessSync(c.orca, constants.X_OK);
	const binary = realpathSync.native(c.orca);
	requireFact(
		outside(c.root, binary) &&
			outside(c.root, c.orca) &&
			lstatSync(binary).isFile(),
		"OUT_OF_SCOPE",
	);
	if (process.platform !== "win32")
		requireFact((lstatSync(binary).mode & 0o022) === 0, "AUTH_REQUIRED");
	if (c.reviewRoot) {
		canonical(c.reviewRoot, true);
		requireFact(
			[home, c.root].every(
				(p) =>
					outside(p, c.reviewRoot as string) &&
					outside(c.reviewRoot as string, p),
			) && outside(c.reviewRoot, binary),
			"OUT_OF_SCOPE",
		);
	}
	for (const name of ["state", "controller"])
		for (const suffix of ["", "-journal", "-wal", "-shm"]) {
			const file = join(home, `${name}.sqlite${suffix}`);
			if (existsSync(file) || lstatSync(file, { throwIfNoEntry: false }))
				canonical(file, false, true);
		}
	return c;
}
