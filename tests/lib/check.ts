declare const process: any, require: any;

let passed = 0;
const failed: string[] = [];
/** every check in order, for bisect.mjs */
const results: { name: string; good: boolean }[] = [];
const times = new Map<string, number>();

/** One thing that has to hold. `extra` is shown if it does not. */
export const ok = (name: string, good: unknown, extra: unknown = ""): void => {
    const n = (times.get(name) ?? 0) + 1;
    times.set(name, n);
    results.push({ name: n === 1 ? name : `${name} (${n})`, good: !!good });
    if (good) passed++;
    else {
        failed.push(name);
        console.log("FAIL", name, JSON.stringify(extra)?.slice(0, 500));
    }
};

/** Runs a file's checks, and ends with how they went. */
export const checks = (run: () => Promise<void>): void => {
    run().catch((err: unknown) => {
        console.log(err instanceof Error ? err.stack : err);
        ok("no error, but: " + (err instanceof Error ? err.message : String(err)), false);
    }).finally(() => {
        console.log(`${passed} passed, ${failed.length} failed`);
        if (process.env.RESULTS) require("fs").writeFileSync(process.env.RESULTS, JSON.stringify(results));
        process.exit(failed.length ? 1 : 0);
    });
};
