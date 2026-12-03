// Builds each test file and runs it. Names after the command pick files:
//   node tests/run.mjs exchange messages
// plugin.test.ts tests the built file, so build first.
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "node_modules", ".cache", "tests");
mkdirSync(out, { recursive: true });
const makeVectors = process.argv[2] === "--make-vectors";
const wanted = process.argv.slice(2);
const files = makeVectors ? ["make-vectors.ts"] : readdirSync(here).filter((f) => f.endsWith(".test.ts"))
    .filter((f) => wanted.length === 0 || wanted.some((w) => f.startsWith(w)));
if (files.length === 0) throw new Error("no such test");

const failed = [];
for (const file of files) {
    const outfile = join(out, file.replace(/\.ts$/, ".cjs"));
    await build({
        entryPoints: [join(here, file)], bundle: true, platform: "node", format: "cjs", charset: "utf8", outfile,
        loader: { ".txt": "text" }, external: ["jsdom", "@napi-rs/canvas"], logLevel: "warning",
    });
    console.log(`== ${file}`);
    // the old plugin leaves promises behind that fail; its own bugs are not ours to stop for
    const { status } = spawnSync(process.execPath, ["--unhandled-rejections=none", outfile],
        { stdio: "inherit", env: { ...process.env, TESTS: here }, timeout: 300000 });
    if (status !== 0) failed.push(file);
}
console.log(failed.length ? `FAILED: ${failed.join(", ")}` : "all tests pass");
process.exit(failed.length ? 1 : 0);
