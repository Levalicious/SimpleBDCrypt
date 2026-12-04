// How fast the plugin is, in Chrome:
//   node bench/run.mjs                          everything
//   node bench/run.mjs opening plain            these
//   node bench/run.mjs --before v0.0.1          another commit to compare with
//   node bench/run.mjs --rounds 20 --json out.json
// CHROME may say which Chrome to use. Discord is made up here, and so is the
// network: the numbers compare versions, they do not say what Discord will show.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url)), root = dirname(here);
const CHROME = process.env.CHROME ?? "google-chrome";
const TIMEOUT = 120000;

const args = process.argv.slice(2), options = { before: "4ffb2d2", rounds: "10", json: "" };
const wanted = [];
while (args.length) {
    const a = args.shift();
    if (!a.startsWith("--")) wanted.push(a);
    else if (a.slice(2) in options && args.length) options[a.slice(2)] = args.shift();
    else throw new Error("no such option: " + a);
}
const rounds = Number(options.rounds);
if (!(rounds >= 1)) throw new Error("--rounds takes a number");

const BEFORE = "before " + options.before;
const THREE = ["old", BEFORE, "now"];
const LIMITS = [1, 2, 4, 8].map((n) => "limit " + n);
/** name, what it is, how the page is set, whom it compares, its unit and what to show of it */
const cases = [
    ["opening", "open a channel: 50 short encrypted messages", { length: 80, warmup: 10, times: 20 }, THREE, "ms", { first: "first time", warm: "again" }],
    ["opening", "open a channel: 50 long encrypted messages", { length: 1900, warmup: 5, times: 10 }, THREE, "ms", { first: "first time", warm: "again" }],
    ["plain", "messages that are not encrypted", { each: 200, warmup: 10, times: 20 }, ["none", ...THREE], "µs", { received: "one received", list: "a list of 50", sent: "one sent" }],
    ...[10, 100, 1000].map((keys) => ["password", `change the password: ${keys} keys`, { keys, warmup: 2, times: 5 }, THREE, "ms", { change: "time" }]),
    ["pictures", "20 pictures of 0.3 MB, good line (50 ms, 100 Mbit/s)", { latency: 50, megabits: 100 }, LIMITS, "ms", { first: "first shown", all: "all shown" }],
    ["pictures", "20 pictures of 0.3 MB, poor line (150 ms, 10 Mbit/s)", { latency: 150, megabits: 10 }, LIMITS, "ms", { first: "first shown", all: "all shown" }],
];
const chosen = cases.filter(([name]) => wanted.length === 0 || wanted.includes(name));
const unknown = wanted.find((w) => !cases.some(([name]) => name === w));
if (unknown) throw new Error("no such benchmark: " + unknown);

// --- the versions ----------------------------------------------------------------

const cache = join(root, "node_modules", ".cache", "bench");
rmSync(cache, { recursive: true, force: true });
mkdirSync(cache, { recursive: true });

/** The source of a commit. */
const sourceOf = (commit) => {
    const dir = mkdtempSync(join(cache, "src-"));
    const tar = execFileSync("git", ["archive", commit, "src"], { cwd: root, maxBuffer: 1 << 28 });
    execFileSync("tar", ["x", "-C", dir], { input: tar });
    return join(dir, "src");
};

/** The page with one version of src/; `limit` is how many files it loads at once. */
const bundle = async (src, limit) => {
    const { outputFiles } = await build({
        absWorkingDir: root, entryPoints: ["bench/page.ts"], bundle: true, write: false, platform: "browser", format: "iife",
        charset: "utf8", target: "es2022", loader: { ".txt": "text" }, logLevel: "warning",
        plugins: [{ name: "version", setup: (b) => {
            b.onResolve({ filter: /^\.\.\/src\// }, ({ path, importer }) =>
                importer === join(here, "page.ts") ? { path: join(src, path.slice("../src/".length) + ".ts") } : undefined);
            b.onLoad({ filter: /[\\/]src[\\/]files\.ts$/ }, ({ path }) => {
                if (limit === undefined) return undefined;
                const text = readFileSync(path, "utf8"), parts = text.split("const DOWNLOADS = 1;");
                if (parts.length !== 2) throw new Error("cannot set the download limit");
                return { contents: parts.join(`const DOWNLOADS = ${limit};`), loader: "ts" };
            });
        } }],
    });
    return outputFiles[0].text;
};

const now = join(root, "src");
const bundles = new Map([["now", await bundle(now)], ["old", await bundle(now)], ["none", await bundle(now)]]);
if (chosen.some(([, , , versions]) => versions.includes(BEFORE))) bundles.set(BEFORE, await bundle(sourceOf(options.before)));
for (const limit of LIMITS) bundles.set(limit, await bundle(now, Number(limit.split(" ")[1])));
const sdc = readFileSync(join(root, "tests", "sdc", "SimpleDiscordCrypt.user.js"));

// --- the browser --------------------------------------------------------------------

let finish = () => {};
// the headers make the browser's clock finer
const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cache-Control": "no-store" };
const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const send = (type, body) => response.writeHead(200, { ...headers, "Content-Type": type + "; charset=utf-8" }).end(body);
    if (url.pathname === "/done") {
        const parts = [];
        request.on("data", (d) => parts.push(d)).on("end", () => { send("text/plain", ""); finish(JSON.parse(Buffer.concat(parts).toString())); });
    } else if (url.pathname === "/page.js") send("text/javascript", bundles.get(url.searchParams.get("version")));
    else if (url.pathname === "/sdc.js") send("text/javascript", sdc);
    else if (url.pathname === "/") send("text/html", `<!doctype html><body><div id="app-mount"></div><script src="/page.js?version=${encodeURIComponent(url.searchParams.get("version"))}"></script>`);
    else response.writeHead(404, headers).end();
});
await new Promise((done) => { server.listen(0, "127.0.0.1", done); });
const { port } = server.address();

/** One page, on its own. */
const run = (bench, version, sizes) => new Promise((done, fail) => {
    const profile = mkdtempSync(join(tmpdir(), "sbdc-bench-"));
    const query = new URLSearchParams({ bench, version, sizes: JSON.stringify(sizes) });
    const chrome = spawn(CHROME, [
        "--headless=new", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions",
        "--disable-component-update", "--disable-background-networking", "--disable-sync", "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", `http://127.0.0.1:${port}/?${query}`,
    ], { stdio: "ignore", detached: true });
    const end = (f, value) => {
        clearTimeout(timer);
        finish = () => {};
        chrome.removeAllListeners("close");
        const clean = () => { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); f(value); };
        if (chrome.exitCode !== null || chrome.pid === undefined) return clean();
        chrome.once("close", clean);
        try { process.kill(-chrome.pid, "SIGKILL"); } catch { chrome.kill("SIGKILL"); }
    };
    const timer = setTimeout(() => end(fail, new Error(`${bench}, ${version}: took too long`)), TIMEOUT);
    chrome.once("error", (err) => end(fail, err));
    chrome.once("close", () => end(fail, new Error("Chrome closed")));
    finish = ({ result, error }) => error ? end(fail, new Error(`${bench}, ${version}: ${error}`)) : end(done, result);
});

// --- the numbers ------------------------------------------------------------------------

const at = (sorted, q) => {
    const i = (sorted.length - 1) * q, low = Math.floor(i);
    return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (i - low);
};
const stats = (samples) => {
    const s = samples.toSorted((a, b) => a - b);
    return { median: at(s, 0.5), q1: at(s, 0.25), q3: at(s, 0.75), min: s[0], max: s.at(-1), n: s.length };
};
const show = (x) => x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2);

const report = [];
for (const [bench, title, sizes, versions, unit, parts] of chosen) {
    const samples = new Map(versions.map((v) => [v, {}]));
    for (let round = 0; round < rounds; round++)
        // another one goes first each time
        for (let i = 0; i < versions.length; i++) {
            const v = versions[(i + round) % versions.length];
            const result = await run(bench, v, sizes);
            // a page's samples are alike: only its middle one counts
            for (const [part, values] of Object.entries(result)) (samples.get(v)[part] ??= []).push(stats(values).median);
        }
    console.log(`\n${title} (${unit})`);
    for (const [part, label] of Object.entries(parts)) {
        console.log(`  ${label}`.padEnd(20) + ["median", "middle half", "min", "max", "n"].map((h, i) => h.padStart([10, 18, 10, 10, 5][i])).join(""));
        for (const v of versions) {
            const x = stats(samples.get(v)[part]);
            report.push({ bench, title, part, version: v, unit, ...x, samples: samples.get(v)[part] });
            console.log(`    ${v}`.padEnd(20) + show(x.median).padStart(10) + `${show(x.q1)} to ${show(x.q3)}`.padStart(18) + show(x.min).padStart(10) + show(x.max).padStart(10) + String(x.n).padStart(5));
        }
    }
}
server.close();
if (options.json) writeFileSync(options.json, JSON.stringify(report, null, 1));
