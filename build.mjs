import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

/** Builds the plugin; `over` is for the tests. */
export const buildPlugin = (over = {}) => build({
    absWorkingDir: root,
    entryPoints: ["src/index.ts"],
    bundle: true,
    format: "cjs",
    platform: "browser",
    target: "es2022",
    outfile: "SimpleBDCrypt.plugin.js",
    charset: "utf8",
    loader: { ".txt": "text" },
    banner: { js: readFileSync(join(root, "src/meta.txt"), "utf8") },
    footer: { js: "module.exports = module.exports.default;" },
    ...over,
});

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildPlugin();
