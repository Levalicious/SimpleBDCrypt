// Code that is partly of one version and partly of another, declaration by
// declaration. Every function, class member and member of a top-level object
// that differs is a change that can be switched on by itself.
//
// esbuild lays code out the same way whoever wrote it: each top-level statement
// starts at the margin and each member two spaces in, so it splits by line.
import { transformSync } from "esbuild";

const plain = (code, tsconfigRaw) => transformSync(code, {
    loader: "ts", tsconfigRaw, charset: "utf8", legalComments: "none", logLevel: "silent",
    // a template can hold lines of its own
    supported: { "template-literal": false },
}).code;

const splitLines = (lines, starts) => {
    const out = [];
    for (const line of lines) if (starts(line) || out.length === 0) out.push(line); else out[out.length - 1] += "\n" + line;
    return out;
};

const HEAD = /^(?:(?:async )?function\*? ?|class |const |let |var )([\w$]+)/;
const MEMBER = /^ {2}((?:static |async |get |set |\*)*)(["'#]?[\w$-]+["']?)/;

/** A class or an object, taken apart; null for anything else. */
const members = (text) => {
    const lines = text.split("\n"), end = lines.at(-1);
    const isClass = /^(?:class |(?:const|let|var) [\w$]+ = class\b).*\{$/.test(lines[0]) && /^\};?$/.test(end);
    const isObject = !isClass && /^(?:const|let|var) [\w$]+ = \{$/.test(lines[0]) && end === "};";
    if (!isClass && !isObject || lines.length < 3) return null;
    const list = splitLines(lines.slice(1, -1), (line) => /^ {2}[^\s})\]]/.test(line)).map((raw) => {
        const member = isObject ? raw.replace(/,$/, "") : raw, m = MEMBER.exec(member);
        return { key: m && !member.startsWith("  static {") ? m[1].replace("async ", "").replace("*", "") + m[2] : null, text: member };
    });
    return { first: lines[0], end, list, glue: isObject ? ",\n" : "\n" };
};

/** The parts of a file, in order. One without a key has no name to go by. */
const parse = (code, tsconfigRaw) => {
    const imports = [], parts = [];
    const statements = splitLines(plain(code, tsconfigRaw).split("\n").filter((l) => l !== "" && l !== '"use strict";'), (l) => /^[^\s})\]]/.test(l));
    for (const statement of statements) {
        if (/^import\b/.test(statement)) { imports.push(statement); continue; }
        const byDefault = statement.startsWith("export default "), exported = /^export (?!default |\{|\*)/.test(statement);
        const text = exported ? statement.slice("export ".length) : statement;
        parts.push({ key: byDefault ? "default" : HEAD.exec(text)?.[1] ?? null, text, exported });
    }
    return { imports, parts };
};

/** Both lists in one order: what only `old` has goes after what it followed. */
const merge = (old, now) => {
    const same = (a, b) => a.key !== null ? a.key === b.key : b.key === null && a.text === b.text;
    const out = now.map((n) => ({ now: n, old: old.find((o) => same(o, n)) }));
    let at = -1;
    for (const o of old) {
        const there = out.findIndex((e) => e.old === o);
        if (there >= 0) at = there;
        else out.splice(++at, 0, { old: o });
    }
    return out;
};

/** One import of each name; where the versions differ on its source, the new. */
const joinImports = (old, now) => {
    const names = new Map(), bare = new Set();
    for (const line of [...old, ...now]) {
        const m = /^import (?:(.*) from )?(".*");$/s.exec(line);
        if (!m) { bare.add(line); continue; }
        if (m[1] === undefined) { bare.add(line); continue; }
        const braces = /\{([^}]*)\}/.exec(m[1]);
        for (const one of (braces?.[1] ?? "").split(",").map((x) => x.trim()).filter(Boolean))
            names.set(one.split(" as ").at(-1), `import { ${one} } from ${m[2]};`);
        for (const one of m[1].replace(/\{[^}]*\}/, "").split(",").map((x) => x.trim()).filter(Boolean))
            names.set(one.replace("* as ", ""), `import ${one} from ${m[2]};`);
    }
    return [...bare, ...names.values()];
};

/**
 * The changes from one version of a file to another, and the file with some of
 * them on. What only one version has is always there: by itself it does
 * nothing. A statement without a name is run or not, so it is a change.
 */
export const mixer = (name, oldCode, newCode, tsconfigRaw = "{}") => {
    if (oldCode === undefined || newCode === undefined || oldCode === newCode)
        return { changes: [], render: () => newCode ?? oldCode };
    const whole = { changes: [name], render: (on) => on.has(name) ? newCode : oldCode };
    if (!name.endsWith(".ts")) return whole;

    let old, now;
    try { old = parse(oldCode, tsconfigRaw); now = parse(newCode, tsconfigRaw); } catch { return whole; }
    const changes = [];
    const add = (id) => { let k = id; for (let i = 2; changes.includes(k); i++) k = `${id} (${i})`; changes.push(k); return k; };
    /** A function of what is on, giving the text of one entry or null. */
    const entry = (e, prefix) => {
        if (e.old && e.now && e.old.text === e.now.text) return () => e.now.text;
        const one = e.now ?? e.old;
        if (one.key === null) {
            const id = add(`${prefix}${e.now ? "" : "without "}${one.text.trim().replace(/\s+/g, " ").slice(0, 50)}`);
            return (on) => on.has(id) === !!e.now ? one.text : null;
        }
        if (!e.old || !e.now) return () => one.text;
        const a = members(e.old.text), b = members(e.now.text);
        if (a && b && a.first === b.first && a.glue === b.glue) {
            const inner = merge(a.list, b.list).map((m) => entry(m, `${prefix}${one.key}.`));
            return (on) => [b.first, inner.map((f) => f(on)).filter((t) => t !== null).join(b.glue), b.end].join("\n");
        }
        const id = add(prefix + one.key);
        return (on) => on.has(id) ? e.now.text : e.old.text;
    };
    const entries = merge(old.parts, now.parts).map((e) => {
        const text = entry(e, name + ": "), exported = !!(e.old?.exported || e.now?.exported);
        return (on) => { const t = text(on); return t !== null && exported ? "export " + t : t; };
    });
    const imports = joinImports(old.imports, now.imports);
    const render = (on) => [...imports, ...entries.map((f) => f(on)).filter((t) => t !== null)].join("\n") + "\n";
    // two versions that cannot stand in one file are switched as a whole
    try { plain(render(new Set()), tsconfigRaw); plain(render(new Set(changes)), tsconfigRaw); } catch { return whole; }
    return { changes, render };
};
