import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { hash, digest, requireFact } from "../src/domain/core.js";

const manifest: [string, string][] = [];
function collect(path: string) {
	const s = lstatSync(path);
	if (s.isDirectory()) {
		for (const name of readdirSync(path).sort()) collect(`${path}/${name}`);
	} else {
		requireFact(s.isFile() && s.nlink === 1, "OUT_OF_SCOPE");
		manifest.push([path, hash(readFileSync(path))]);
	}
}
for (const path of [
	".node-version",
	"package.json",
	"package-lock.json",
	"tsconfig.json",
	"src",
	"tests",
	"examples",
])
	collect(path);
console.log(
	JSON.stringify({ files: manifest.length, candidate: digest(manifest) }),
);
