// Builds each test file and runs it, unless it passed before and nothing it
// uses has changed since.
//   node tests/run.mjs                      what may have changed
//   node tests/run.mjs --all                everything
//   node tests/run.mjs exchange messages    these, whether changed or not
// plugin.test.ts tests the built file, so build first.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { buildPlugin } from "../build.mjs";
import { bundle, root, start, tests } from "./lib/bundle.mjs";
import { fingerprint, openRecords } from "./lib/records.mjs";

const out = join(root, "node_modules", ".cache", "tests");
mkdirSync(out, { recursive: true });

const args = process.argv.slice(2);
const wanted = args.filter((a) => !a.startsWith("--"));
const unknown = args.find((a) => a.startsWith("--") && a !== "--all" && a !== "--make-vectors");
if (unknown) throw new Error("no such option: " + unknown);

if (args.includes("--make-vectors")) {
    const file = join(out, "make-vectors.cjs");
    await bundle("tests/make-vectors.ts", file);
    process.exit(await start(file) === 0 ? 0 : 1);
}

const always = args.includes("--all") || wanted.length > 0;
const files = readdirSync(tests).filter((f) => f.endsWith(".test.ts"))
    .filter((f) => wanted.length === 0 || wanted.some((w) => f.startsWith(w)));
if (files.length === 0) throw new Error("no such test");

/** Whether the built plugin is what the source makes. */
const isBuilt = async () => {
    const file = join(root, "SimpleBDCrypt.plugin.js");
    const { outputFiles } = await buildPlugin({ write: false });
    return existsSync(file) && readFileSync(file).equals(Buffer.from(outputFiles[0].contents));
};

const records = openRecords(root, join(out, "passed.json"));
const failed = [], skipped = [];
for (const file of files) {
    if (file === "plugin.test.ts" && !await isBuilt()) {
        console.log(`== ${file}\nFAIL SimpleBDCrypt.plugin.js is not built from this source: yarn build`);
        failed.push(file);
        continue;
    }
    const outfile = join(out, file.replace(/\.ts$/, ".cjs")), reads = outfile + ".reads";
    await bundle("tests/" + file, outfile);
    const print = fingerprint(root, readFileSync(outfile));
    if (!always && records.passed(file, print)) { skipped.push(file); continue; }
    console.log(`== ${file}`);
    rmSync(reads, { force: true });
    const began = Date.now();
    const code = await start(outfile, { env: { READS: reads, READS_ROOT: root }, args: ["--require", join(tests, "lib", "reads.cjs")] });
    if (code !== 0) failed.push(file);
    else if (existsSync(reads)) records.add(file, print, JSON.parse(readFileSync(reads, "utf8")), began);
}
if (skipped.length) console.log(`passed before, nothing they use has changed: ${skipped.map((f) => f.replace(".test.ts", "")).join(", ")}`);
console.log(failed.length ? `FAILED: ${failed.join(", ")}` : "all tests pass");
process.exit(failed.length ? 1 : 0);
