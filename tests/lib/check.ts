declare const process: { exit(code: number): never };

let passed = 0;
const failed: string[] = [];

/** One thing that has to hold. `extra` is shown if it does not. */
export const ok = (name: string, good: unknown, extra: unknown = ""): void => {
    if (good) passed++;
    else {
        failed.push(name);
        console.log("FAIL", name, JSON.stringify(extra)?.slice(0, 500));
    }
};

/** Runs a file's checks, and ends with how they went. */
export const checks = (run: () => Promise<void>): void => {
    run().catch((err: unknown) => ok("no error", false, err instanceof Error ? err.stack : err)).finally(() => {
        console.log(`${passed} passed, ${failed.length} failed`);
        process.exit(failed.length ? 1 : 0);
    });
};
