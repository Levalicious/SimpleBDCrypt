// Loaded before a test: writes down which of the project's files it looks at.
const fs = require("node:fs"), path = require("node:path");
const { fileURLToPath } = require("node:url");
const { READS, READS_ROOT: root } = process.env;
const { writeFileSync } = fs;
const seen = new Set();

const note = (file) => {
    if (typeof file === "number" || file == null) return;
    const full = path.resolve(file instanceof URL ? fileURLToPath(file) : String(file));
    const rel = path.relative(root, full);
    if (!rel.startsWith("..") && !rel.split(path.sep).includes("node_modules")) seen.add(rel);
};
const watch = (target, names) => {
    for (const name of names) {
        const original = target[name];
        if (typeof original === "function")
            target[name] = Object.assign(function (file, ...rest) { note(file); return original.call(this, file, ...rest); }, original);
    }
};
const names = ["readFile", "open", "stat", "lstat", "access", "readdir", "opendir", "realpath"];
watch(fs, [...names, ...names.map((name) => name + "Sync"), "existsSync", "createReadStream", "copyFile", "copyFileSync"]);
watch(fs.promises, [...names, "copyFile"]);

process.on("exit", () => {
    for (const file of Object.keys(require.cache)) note(file);
    writeFileSync(READS, JSON.stringify([...seen].sort()));
});
