// Sanity check that every entry point in package.json "exports" can be loaded on its own, with both require and
// import. Each one runs in a fresh process, so module caching from other imports can't hide circular import problems.

import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

const failures = [];
for (const subpath of Object.keys(pkg.exports)) {
    const specifier = pkg.name + subpath.slice(1);
    for (const [type, code] of [
        ["require", `require(${JSON.stringify(specifier)});`],
        ["import", `await import(${JSON.stringify(specifier)});`],
    ]) {
        const result = spawnSync(
            process.execPath,
            [
                "--input-type",
                type === "require" ? "commonjs" : "module",
                "--eval",
                code,
            ],
            { cwd: root, encoding: "utf8" },
        );
        if (result.status !== 0) {
            failures.push(`${type} ${specifier}\n${result.stderr}`);
        }
    }
}

assert.strictEqual(failures.length, 0, failures.join("\n"));
