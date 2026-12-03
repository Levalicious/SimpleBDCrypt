// What passed, so that it need not run again: the code a test ran, as a hash,
// and a hash of every file it looked at while running.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const KEEP = 50;
const sha = (...parts) => parts.reduce((hash, part) => hash.update(String(part.length)).update(":").update(part), createHash("sha256")).digest("hex");

const look = (file) => !existsSync(file) ? "none"
    : statSync(file).isDirectory() ? sha(readdirSync(file).sort().join("\n")) : sha(readFileSync(file));

/** The hash of a test's code and of what all tests stand on. */
export const fingerprint = (root, code) => {
    const lib = join(root, "tests", "lib");
    return sha(code, process.version, process.platform, process.arch,
        ...["NODE_OPTIONS", "TZ", "LANG", "LC_ALL"].map((name) => process.env[name] ?? ""),
        ...[join(root, "yarn.lock"), join(root, "node_modules", ".yarn-integrity"), join(root, "tests", "run.mjs"),
            ...readdirSync(lib).filter((f) => /\.[mc]js$/.test(f)).sort().map((f) => join(lib, f))].map(look));
};

export const openRecords = (root, file) => {
    let records = {};
    try { records = JSON.parse(readFileSync(file, "utf8")); } catch { /* none yet */ }
    const of = (test) => records[test] ?? [];
    return {
        passed: (test, print) => of(test).some((r) => r.print === print
            && Object.entries(r.files).every(([path, hash]) => look(join(root, path)) === hash)),
        /** A file that was written after the test began is not vouched for. */
        add: (test, print, paths, began) => {
            if (paths.some((path) => existsSync(join(root, path)) && statSync(join(root, path)).mtimeMs >= began)) return;
            const files = Object.fromEntries(paths.map((path) => [path, look(join(root, path))]));
            records[test] = [{ print, files }, ...of(test).filter((r) => r.print !== print || JSON.stringify(r.files) !== JSON.stringify(files))].slice(0, KEEP);
            writeFileSync(file, JSON.stringify(records));
        },
    };
};
