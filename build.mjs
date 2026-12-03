import { build } from "esbuild";
import { readFileSync } from "node:fs";

await build({
    entryPoints: ["src/index.ts"],
    bundle: true,
    format: "cjs",
    platform: "browser",
    target: "es2022",
    outfile: "SimpleBDCrypt.plugin.js",
    charset: "utf8",
    banner: { js: readFileSync("src/meta.txt", "utf8") },
    footer: { js: "module.exports = module.exports.default;" },
});