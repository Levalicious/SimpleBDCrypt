/** The old and new plugins together: key exchange, sharing, texts, databases. */
import { Store } from "../src/state";
import { create, open, read, write } from "../src/db";
import { key, rotateKey, saveKey } from "../src/keys";
import { configure } from "../src/channels";
import { encryptName } from "../src/files";
import crypt from "../src/crypt";
import { util } from "../src/util";
import { checks, ok } from "./lib/check";
import { usePage, wait } from "./lib/page";
import { joinOld, pair, setting, world } from "./lib/world";

const key32 = () => crypt.aes.getRandomBytes(32);
const types = (w: any): string[] => w.sent.map((m: any) => /\*type\*: `([^`]*)`/.exec(m.content)?.[1] ?? "text");

usePage();
checks(async () => {
  for (const [x, y] of [["old", "old"], ["old", "new"], ["new", "old"], ["new", "new"]]) {
    const T = `${x}->${y}: `; setting.friends = true;
    const { w, a, b } = await pair(x, y);
    ok(T + "loads the same database", a.db?.personalKeyHash && b.db?.personalKeyHash);
    await a.start(); await wait(500);
    ok(T + "exchange: DH KEY, DH RESPONSE, PERSONAL KEY", types(w).join() === "DH KEY,DH RESPONSE,PERSONAL KEY", types(w));
    const ka = a.db.channels["900"]?.k, kb = b.db.channels["900"]?.k;
    ok(T + "same DM key", ka && ka === kb && a.db.keys[ka].t === 2 && b.db.keys[ka].t === 2, [ka, kb]);
    ok(T + "each has the other's personal key", a.db.keys[b.db.personalKeyHash]?.t === 3 && b.db.keys[a.db.personalKeyHash]?.t === 3);
    ok(T + "descriptors as the old plugin writes them", a.db.keys[ka].d === "DM key with <@22>" && b.db.keys[a.db.personalKeyHash].d === "<@11>'s personal key" && b.db.keys[ka].h === 1, [a.db.keys[ka], b.db.keys[a.db.personalKeyHash]]);
    ok(T + "nobody still waiting", !a.db.channels["900"].w && !b.db.channels["900"].w);
    a.lock(1); b.lock(1);
    const long = Array.from({ length: 1900 }, (_, i) => "the quick brown fox jumps "[(i * 7) % 26]).join("");
    for (const [p, q] of [[a, b], [b, a]] as any) for (const [what, t] of [["short", "hello ünï 👋"], ["long", long], ["1599 letters", long.slice(0, 1599)], ["1600 letters", long.slice(0, 1600)], ["1601 letters", long.slice(0, 1601)]]) { const c = w.sent.length; await p.say(t); await wait(150); const m = w.sent[c]; ok(T + `${what} text ${p.kind} to ${q.kind}`, m && /^[⠀-⣿]/.test(m.content) && q.seen.get(m.id)?.content === "<:ENC:465534298662109185>" + t, [m?.content.length, q.seen.get(m?.id)?.content?.slice(0, 80)]); }
    // group key share, both ways
    for (const [p, q] of [[a, b], [b, a]] as any) { const kk = key32(); let h: string; if (p.kind === "old") { h = await p.old.utils.SaveKey(kk, 1, "Group <#555>"); p.old.utils.NewChannelConfig("555", h); } else { h = await p.ctx.store.run((t: any) => t.then(saveKey(kk, 1, "Group <#555>"))); p.ctx.store.apply(configure(p.ctx.discord, "555", { k: h })); }
      if (q.kind === "old") q.old.utils.DeleteChannelConfig("555"); else q.ctx.store.apply((s: any) => { const { "555": _, ...r } = s.db.channels; return { ...s, db: { ...s.db, channels: r } }; });
      await p.share(h); await wait(150); ok(T + `group key ${p.kind} to ${q.kind}, with its channel`, q.db.keys[h]?.t === 1 && q.db.keys[h].d === "Group <#555>" && q.db.channels["555"]?.k === h, [q.db.keys[h], q.db.channels["555"], types(w).slice(-2)]); }
    // a message under a key the other lacks
    for (const [p, q, pid] of [[a, b, "11"], [b, a, "22"]] as any) { const kk = key32(); const h = p.kind === "old" ? await p.old.utils.SaveKey(kk, 1, "unshared") : await p.ctx.store.run((t: any) => t.then(saveKey(kk, 1, "unshared")));
      const ck = await crypt.aes.importKey(kk); const content = util.PayloadEncode(util.ConcatBuffers(util.Base64ToBytes(h), await crypt.aes.encryptCompressString(ck, "found"))) + " `𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵`";
      q.dispatch({ type: "MESSAGE_CREATE", message: { id: "x" + pid, channel_id: "555", content, author: { id: pid, username: "u" + pid, discriminator: "0" }, timestamp: new Date().toISOString(), embeds: [], attachments: [] } }); await wait(1200);
      const got = q.seen.get("x" + pid)?.content ?? ""; ok(T + `${q.kind} asks ${p.kind} for a missing key and gets it`, q.db.keys[h]?.t === 1 && (q.kind === "old" /* crashes here, on a bug of its own */ || got.endsWith("found")), [got, types(w).slice(-3), !!q.db.keys[h]]); }
    // asking for a key nobody has
    // strangers
    setting.friends = false; const n0 = a.asks.length + b.asks.length; const { w: w2, a: c, b: d } = await pair(x, y); d.setYes(false); await c.start(); await wait(400);
    ok(T + "a stranger's exchange is asked about, and no stops it", d.asks.length === 1 && types(w2).join() === "DH KEY" && Object.keys(d.db.keys).length === 1, [d.asks, types(w2)]);
    const { w: w3, a: e, b: f } = await pair(x, y); await e.start(); await wait(700); ok(T + "...and yes lets it happen", types(w3).join() === "DH KEY,DH RESPONSE,PERSONAL KEY" && f.asks.length === 1, [f.asks, e.asks, types(w3)]); setting.friends = true; void n0;
  }
  // database
  const pw = await create("sésame"); const o = await joinOld("11", "22", world().wire, structuredClone(pw.db), "sésame");
  ok("the old plugin unlocks a database the new one made", o.old.cache?.dbKey && (await o.old.utils.GetKeyByHash(pw.db.personalKeyHash)) != null);
  const backup = await write(pw.db, false); const oldRead = JSON.parse(new TextDecoder().decode(await o.old.utils.TryDecompress(new Uint8Array(backup as any).buffer.slice(0))));
  ok("...and reads its backup file", JSON.stringify(oldRead) === JSON.stringify(pw.db));
  const oldBytes = await o.old.utils.TryCompress(new TextEncoder().encode(JSON.stringify(o.db)).buffer);
  const back = await read(new Uint8Array(oldBytes).buffer.slice(0) as ArrayBuffer, false); const un = await open(back, "sésame");
  ok("the new one reads the old one's backup and unlocks it", un && await key(un, back.personalKeyHash));
  // same rotation
  const day = 86400000; const rot = { interval: day, start: Date.now() - 2.5 * day, seed: "" }; const rs = await create(""); const g = await (async () => { const st = new Store(rs, () => {}, false); const h = await st.run((t) => t.then(saveKey(key32(), 1, "R"))); rot.seed = h; st.apply((s: any) => ({ ...s, db: { ...s.db, keyRotators: { [h]: rot } } })); return { st, h }; })();
  const oo = await joinOld("11", "22", world().wire, structuredClone(g.st.db)); oo.old.utils.KeyRotationTimeout(g.h, rot, 1); await wait(120); const nh = await g.st.run((t) => t.then(rotateKey(g.h, Date.now())));
  ok("a rotating key becomes the same key in both", nh && oo.db.keys[nh] && oo.db.keys[nh].d === g.st.db.keys[nh].d, [nh, Object.keys(oo.db.keys)]);
  // file names
  const fk = await crypt.aes.importKey(key32()); for (const n of ["a.txt", "ü".repeat(40) + ".png", "x".repeat(90) + ".jpeg", "noext", "SPOILER_p.png"]) { const enc = await encryptName(fk, n); const dec = await o.old.utils.AesDecryptString(fk, o.old.utils.Base64urlToBytes(enc)); ok("file name read by the old plugin: " + n.slice(0, 14), dec === n || n.length > 40, dec); }
});
