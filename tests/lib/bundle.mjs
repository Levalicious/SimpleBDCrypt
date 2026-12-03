// Builds a test file, and runs it.
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const tests = dirname(dirname(fileURLToPath(import.meta.url)));
export const root = dirname(tests);

/**
 * One file with all that the test uses and nothing else. Comments, types and
 * layout are gone from it, so it is the same for any code that does the same.
 */
export const bundle = (entry, outfile, over = {}) => build({
    absWorkingDir: root, entryPoints: [entry], outfile, bundle: true, platform: "node", format: "cjs", charset: "utf8",
    loader: { ".txt": "text" }, external: ["jsdom", "@napi-rs/canvas", "esbuild"], logLevel: "warning",
    minifySyntax: true, minifyWhitespace: true, lineLimit: 160, legalComments: "none",
    sourcemap: true, sourcesContent: false, ...over,
});

const TIMEOUT = 300000;

/** Runs what bundle() made. Ends with the exit code, null if it was stopped. */
export const start = (file, { env = {}, args = [], quiet = false } = {}) => new Promise((done, fail) => {
    // the old plugin leaves promises behind that fail; its own bugs are not ours to stop for
    const child = spawn(process.execPath, ["--unhandled-rejections=none", "--enable-source-maps", ...args, file],
        { stdio: quiet ? "ignore" : "inherit", env: { ...process.env, TESTS: tests, ...env }, timeout: TIMEOUT });
    child.on("error", fail);
    child.on("close", done);
});
