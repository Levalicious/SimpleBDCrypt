/** The tools behind `yarn bisect`: the search, and mixing two versions of a file. */
import { checks, ok } from "./lib/check";
import { mixer } from "./lib/mix.mjs";
import { search } from "./lib/search.mjs";

/** What a mixed file exports. */
const load = (code: string): any => new Function(
    code.replace(/^import .*$/gm, "").replace(/^export (?:const|function|class) (\w+)/gm, (all, name) => `${all.slice(7).startsWith("const") ? "var" : all.slice(7).split(" ")[0]} ${name}`)
    + "\nreturn {" + [...code.matchAll(/^export (?:const|function|class) (\w+)/gm)].map((m) => m[1]).join() + "};")();

checks(async () => {
    // the search, on every kind of failure
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let failing = 0, smallest = 0, most = 0, found1 = 0;
    const ROUNDS = 3000, N = 6, all = Array.from({ length: N }, (_, i) => i);
    for (let round = 0; round < ROUNDS; round++) {
        const table = Array.from({ length: 1 << N }, () => ["fails", "passes", "cannot say"][Math.floor(random() * 3)]);
        table[0] = "passes"; table[(1 << N) - 1] = "fails";
        let asked = 0;
        const trial = async (list: number[]) => { asked++; return table[new Set(list).size === list.length ? list.reduce((s, i) => s | 1 << i, 0) : NaN]; };
        const set = await search(all, trial);
        if (await trial(set) === "fails") failing++;
        if ((await Promise.all(set.map((x) => trial(set.filter((y) => y !== x))))).every((a) => a !== "fails")) smallest++;
        most = Math.max(most, asked);
    }
    ok("what it finds always fails", failing === ROUNDS, failing);
    ok("...and not once any one change is left out", smallest === ROUNDS, smallest);
    for (let culprit = 0; culprit < 100; culprit++) {
        let asked = 0;
        const set = await search(Array.from({ length: 100 }, (_, i) => i), async (list: number[]) => { asked++; return list.includes(culprit) ? "fails" : "passes"; });
        if (set.join() === String(culprit) && asked <= 14) found1++;
    }
    ok("one culprit of 100 is found in 14 trials or less", found1 === 100, found1);
    // two pairs across the middle: both have to come from the same pair
    let pairs = 0;
    for (const [a, b, c, d] of [[0, 4, 1, 5], [0, 7, 3, 4], [1, 6, 2, 5], [3, 4, 0, 7], [2, 7, 2, 4]]) {
        const set = new Set(await search([0, 1, 2, 3, 4, 5, 6, 7], async (l: number[]) => l.includes(a) && l.includes(b) || l.includes(c) && l.includes(d) ? "fails" : "passes"));
        if (set.size === 2 && (set.has(a) && set.has(b) || set.has(c) && set.has(d))) pairs++;
    }
    ok("a pair is found whole", pairs === 5, pairs);

    // mixing
    const before = 'import { a, b } from "./x";\nimport d from "./d";\n/** doc */\nexport const one = (n: number): number => n + 1;\nexport const gone = 5;\n'
        + 'export const two = (): string => `a\n{\n  ${one(1)}\nb`;\nexport const thing = {\n  same: 1,\n  f() { return "old f"; },\n  g: () => "old g",\n};\n'
        + 'export class K {\n  x = 1;\n  get v(): number { return this.x; }\n  m(): string { return "old m"; }\n}\n';
    const after = 'import { b, c } from "./x";\nimport * as all from "./all";\n// other doc\nexport const one = (count: number): number => count + 2;\nexport const added = () => one(0);\n'
        + 'export const two = (): string => `a\n{\n  ${one(1)}\nb`;\nexport const thing = {\n  same: 1,\n  f() { return "new f"; },\n  g: () => "new g",\n  h: () => "h",\n};\n'
        + 'export class K {\n  x = 1;\n  get v(): number { return this.x * 10; }\n  m(): string { return "new m"; }\n}\n';
    const m = mixer("f.ts", before, after);
    ok("every part that differs is a change", m.changes.join(" | ") === "f.ts: one | f.ts: thing.f | f.ts: thing.g | f.ts: K.get v | f.ts: K.m", m.changes);
    const none = load(m.render(new Set())), full = load(m.render(new Set(m.changes)));
    const show = (x: any) => [x.one(1), x.two(), x.thing.same, x.thing.f(), x.thing.g(), new x.K().v, new x.K().m()].join("/");
    ok("none on is the old code", show(none) === "2/a\n{\n  2\nb/1/old f/old g/1/old m", show(none));
    ok("all on is the new code", show(full) === "3/a\n{\n  3\nb/1/new f/new g/10/new m", show(full));
    ok("what only one version has is there either way", none.gone === 5 && full.gone === 5 && none.added() === 1 && full.thing.h() === "h");
    const some = load(m.render(new Set(["f.ts: thing.g", "f.ts: K.m"])));
    ok("some on is some of each", show(some) === "2/a\n{\n  2\nb/1/old f/new g/1/new m", show(some));
    const joined = mixer("i.ts", 'import { a, b as x } from "./x";\nimport d from "./d";\nexport const f = () => a + x + d;', 'import { c } from "./x";\nimport * as d from "./e";\nimport "./run";\nexport const f = () => c + d.y;');
    const imports = joined.render(new Set()).split("\n").filter((l: string) => l.startsWith("import")).sort().join("");
    ok("imports are joined", imports === 'import "./run";import * as d from "./e";import { a } from "./x";import { b as x } from "./x";import { c } from "./x";', imports);
    ok("comments, types and layout are no change", mixer("f.ts", "/** x */\nexport const a = (n: number) => { return n; };", "export const a =\n    (n: string) => {\n        return n; // y\n    };").changes.length === 0);
    const run = mixer("f.ts", "export const a = [];\na.push(1);", "export const a = [];\na.push(2);");
    const of = (...on: string[]) => load(run.render(new Set(on))).a.join();
    ok("a statement without a name is taken or left", of() === "1" && of(...run.changes) === "2" && run.changes.length === 2, run.changes);
    ok("a name that moved to a shared const is one change", mixer("f.ts", "export const a = 1, b = 2;", "export const b = 3;\nexport const a = 1;").changes.join() === "f.ts", mixer("f.ts", "export const a = 1, b = 2;", "export const b = 3;\nexport const a = 1;").changes);
    ok("a list is one change", mixer("list.txt", "1", "2").changes.join() === "list.txt" && mixer("list.txt", "1", "2").render(new Set()) === "1");
    ok("a file only one version has is simply there", mixer("n.ts", undefined, "x").render(new Set()) === "x" && mixer("n.ts", "y", undefined).changes.length === 0);
});
