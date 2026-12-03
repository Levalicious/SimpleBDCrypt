// Which changes to src/ make a test fail:
//   node tests/bisect.mjs core              changes since the last commit
//   node tests/bisect.mjs core v0.0.1       changes since that one
//   node tests/bisect.mjs core v0.0.1 ping  only checks with "ping" in the name
// The test is today's; only src/ is taken back, a part at a time.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { buildPlugin } from "../build.mjs";
import { bundle, root, start, tests } from "./lib/bundle.mjs";
import { mixer } from "./lib/mix.mjs";
import { search } from "./lib/search.mjs";

// each trial runs this often; a test that answers differently is no guide
const TIMES = 2;
const CRASH = "the test gets to its end", ERROR = "no error, but: ";

const [test, commit = "HEAD", part = ""] = process.argv.slice(2);
const quit = (text) => { console.log(text); process.exit(1); };
if (!test || !existsSync(join(tests, test + ".test.ts")))
    quit("which test? " + readdirSync(tests).filter((f) => f.endsWith(".test.ts")).map((f) => f.replace(".test.ts", "")).join(", "));

const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });
let hash;
try { hash = git("rev-parse", "--verify", "--quiet", "--end-of-options", commit + "^{commit}").trim(); } catch { quit("no such commit: " + commit); }

const isSource = (f) => /\.(ts|txt)$/.test(f) && !f.endsWith(".d.ts");
const oldFiles = new Map(git("ls-tree", "-r", "-z", "--name-only", hash, "src/").split("\0").filter(isSource)
    .map((f) => [f.slice("src/".length), git("show", `${hash}:${f}`)]));
const newFiles = new Map(readdirSync(join(root, "src"), { recursive: true }).map((f) => f.split(sep).join("/")).filter(isSource)
    .map((f) => [f, readFileSync(join(root, "src", f), "utf8")]));
const tsconfig = readFileSync(join(root, "tsconfig.json"), "utf8");
const mixers = new Map([...new Set([...oldFiles.keys(), ...newFiles.keys()])].sort()
    .map((f) => [f, mixer(f, oldFiles.get(f), newFiles.get(f), tsconfig)]));

/** Hands esbuild the mixed source; a file that is gone counts as still there. */
const source = (on) => ({ name: "source", setup: (b) => {
    const inSrc = (path) => relative(join(root, "src"), path).split(sep).join("/");
    b.onResolve({ filter: /^\./ }, ({ path, resolveDir }) => {
        const full = join(resolveDir, path), found = [full, full + ".ts"].find((p) => mixers.has(inSrc(p)));
        return found ? { path: found } : undefined;
    });
    b.onLoad({ filter: /\.(ts|txt)$/ }, ({ path }) => {
        const mix = mixers.get(inSrc(path));
        return mix && { contents: mix.render(on), loader: path.endsWith(".txt") ? "text" : "ts", resolveDir: join(path, "..") };
    });
} });

const work = mkdtempSync(join(root, "node_modules", ".bisect-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

let runs = 0, trials = 0;
/** How each check went, as a Map; null if it cannot be built. */
const runOnce = async (file, plugin) => {
    const results = join(work, `${runs++}.json`);
    await start(file, { quiet: true, env: { RESULTS: results, ...(plugin && { PLUGIN: plugin }) } });
    if (!existsSync(results)) return new Map([[CRASH, false]]);
    return new Map([[CRASH, true], ...JSON.parse(readFileSync(results, "utf8")).map((r) => [r.name, r.good])]);
};
const attempt = async (on, used) => {
    const n = trials++, file = join(work, `${n}.cjs`), plugin = test === "plugin" ? join(work, `${n}.plugin.js`) : null;
    try {
        const { metafile } = await bundle(`tests/${test}.test.ts`, file, { plugins: [source(on)], logLevel: "silent", metafile: true });
        const built = plugin && await buildPlugin({ outfile: plugin, plugins: [source(on)], logLevel: "silent", metafile: true });
        for (const path of [...Object.keys(metafile.inputs), ...Object.keys(built?.metafile.inputs ?? {})]) used?.add(path);
    } catch (err) { return { why: err.message }; }
    return { runs: await Promise.all(Array.from({ length: TIMES }, () => runOnce(file, plugin))) };
};
const tried = new Map();
const attemptOnce = (list) => {
    const key = [...list].sort().join("\n");
    if (!tried.has(key)) tried.set(key, attempt(new Set(list)));
    return tried.get(key);
};

const answer = (run, check) => {
    if (check === CRASH) return run.get(CRASH) ? "passes" : "fails";
    if (!run.get(CRASH)) return "cannot say";
    if (run.has(check)) return run.get(check) ? "passes" : "fails";
    // an error that did not come, unless another stopped the test
    return check.startsWith(ERROR) && ![...run.keys()].some((k) => k.startsWith(ERROR)) ? "passes" : "cannot say";
};
const trialOf = (check) => async (list) => {
    const { runs: all } = await attemptOnce(list);
    if (!all) return "cannot say";
    const answers = new Set(all.map((run) => answer(run, check)));
    if (answers.size > 1) throw new Error(`with the same code it once ${[...answers].join(" and once ")}; make the test steady first`);
    return [...answers][0];
};

const used = new Set();
const now = await attempt(new Set([...mixers.values()].flatMap((m) => m.changes)), used);
if (!now.runs) quit("it does not build:\n" + now.why);
const before = await attempt(new Set(), used);
const changes = [...mixers].filter(([f]) => used.has("src/" + f)).flatMap(([, m]) => m.changes);
// now and before, under the keys the search asks for
tried.set([...changes].sort().join("\n"), Promise.resolve(now));
tried.set("", Promise.resolve(before));

const name = `${commit} (${hash.slice(0, 8)})`;
if (changes.length === 0) quit(`nothing that ${test} uses has changed since ${name}; name an older commit`);
const failing = [...new Set(now.runs.flatMap((run) => [...run].filter(([, good]) => !good).map(([check]) => check)))].filter((c) => c.includes(part));
if (failing.length === 0) quit(`nothing fails in ${test}`);
if (!before.runs) quit(`${test} cannot be built with the source of ${name}:\n${before.why}`);

console.log(`${test}: ${failing.length} failing, ${changes.length} changes since ${name}`);
const groups = new Map();
const put = (title, check) => groups.set(title, [...groups.get(title) ?? [], check]);
let unclear = false;
for (const check of failing) {
    const trial = trialOf(check);
    try {
        const at = await trial([]), end = await trial(changes);
        if (end !== "fails") throw new Error(`it ${end} once the versions are mixed`);
        if (at === "fails") { put(`it fails with the source of ${name} too, or because of something that is wholly new`, check); unclear = true; continue; }
        if (at === "cannot say") { put(`with the source of ${name} the test does not get that far`, check); unclear = true; continue; }
        const found = await search(changes, trial), lines = [];
        for (const one of found) {
            const without = found.length > 1 ? await trial(found.filter((f) => f !== one)) : at;
            lines.push(one + (without === "cannot say" ? "   (perhaps only for the rest to run)" : ""));
        }
        put((found.length > 1 ? "together:\n    " : "") + lines.join("\n    "), check);
    } catch (err) { put(err.message, check); unclear = true; }
}
for (const [title, names] of groups) console.log(`\n  ${title}\n${names.map((n) => "      breaks: " + n).join("\n")}`);
console.log(`\n${trials} trials, ${TIMES} runs each`);
process.exit(unclear ? 1 : 0);
