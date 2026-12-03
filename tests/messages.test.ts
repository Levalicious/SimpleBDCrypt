/** The same messages, shown by the old plugin and the new one. */
import { Store } from "../src/state";
import { create } from "../src/db";
import { key, saveKey } from "../src/keys";
import crypt from "../src/crypt";
import { util } from "../src/util";
import { checks, ok } from "./lib/check";
import { usePage, wait } from "./lib/page";
import { joinNew, joinOld, setting, world } from "./lib/world";

const key32 = () => crypt.aes.getRandomBytes(32);

usePage();
checks(async () => {
  const st = await create(""); const tmp = new Store(st, () => {}, false);
  const g = await tmp.run((t) => t.then(saveKey(key32(), 1, "My group <#555>"))); const p2 = await tmp.run((t) => t.then(saveKey(key32(), 3, "<@22>'s personal key"))); const c2 = await tmp.run((t) => t.then(saveKey(key32(), 2, "DM key with <@22>")));
  const mk = (over: any) => ({ ...tmp.db, ...over });
  const cases: [string, any, any][] = []; const now = new Date().toISOString();
  const enc = async (h: string, text: string | null) => { const k = (await key(tmp.state, h))!; return util.PayloadEncode(util.ConcatBuffers(util.Base64ToBytes(h), text === null ? new Uint8Array(0) : await crypt.aes.encryptCompressString(k, text))); };
  const end = " `𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵`"; const M = (o: any) => ({ id: "1", channel_id: "555", author: { id: "22", username: "u22", discriminator: "0" }, timestamp: now, embeds: [], attachments: [], mentions: [], ...o });
  const me = tmp.db.personalKeyHash; const on = (k: string) => ({ channels: { "555": { k, e: 1, l: 1, d: "<#555>" }, "900": { k, e: 1, l: 1, d: "DM with <@22>" } } });
  const texts: [string, string][] = [["plain", "hello"], ["youtube", "see https://www.youtube.com/watch?v=abc_123&t=1m5s ok"], ["youtube list", "https://www.youtube.com/watch?v=a1&list=x"], ["youtu.be", "https://youtu.be/xyz?t=90"], ["image link", "https://i.imgur.com/a.png"], ["cdn image", "https://cdn.discordapp.com/attachments/1/2/a.jpg?ex=1"], ["not an image", "https://i.imgur.com/abc"], ["hidden link", "<https://youtu.be/xyz> https://youtu.be/abc"], ["two links", "https://youtu.be/aa https://i.imgur.com/b.gif"], ["mention me", "hi <@11>"], ["mention me !", "hi <@!11>"], ["everyone", "@everyone look"], ["here in link", "https://a.com/@here x"], ["role", "<@&1234567890123456> x"], ["code", "```js\nx\n```"], ["old prefix text", "NOENC: x"], ["braille", "⠀⠁⠂"], ["newline", "a\n\nb"]];
  for (const [n, t] of texts) cases.push([n, on(me), M({ content: await enc(me, t) + end })]);
  cases.push(["empty body", on(me), M({ content: await enc(me, null) + end })]);
  for (const [n, cfg] of [["no channel config", {}], ["channel uses personal", on(me)], ["channel uses group", on(g)], ["channel uses DM key", on(c2)]] as any) for (const [kn, h] of [["my personal", me], ["their personal", p2], ["group", g], ["DM key", c2]] as any) cases.push([`key ${kn}, ${n}`, cfg, M({ content: await enc(h, "x") + end })]);
  for (const [kn, h] of [["group", g]] as any) cases.push(["empty body, other key " + kn, on(me), M({ content: await enc(h, null) + end })]);
  const emb = (name: string, d: string, f = "𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵") => [{ author: { name }, footer: { text: f }, description: d }];
  cases.push(["embed message", on(me), M({ content: "", embeds: emb("-----ENCRYPTED MESSAGE-----", await enc(me, "from embed")) })]);
  cases.push(["embed, old footer", on(me), M({ content: "", embeds: emb("-----ENCRYPTED MESSAGE-----", await enc(me, "from embed"), "SimpleDiscordCrypt") })]);
  cases.push(["embed, other footer", on(me), M({ content: "", embeds: emb("-----ENCRYPTED MESSAGE-----", await enc(me, "x"), "else") })]);
  cases.push(["embed, not braille", on(me), M({ content: "", embeds: emb("-----ENCRYPTED MESSAGE-----", "hello") })]);
  cases.push(["two embeds", on(me), M({ content: "", embeds: [...emb("-----ENCRYPTED MESSAGE-----", await enc(me, "x")), {}] })]);
  cases.push(["old ending", on(me), M({ content: await enc(me, "x") + " `SimpleDiscordCrypt`" })]);
  cases.push(["broken body", on(me), M({ content: util.PayloadEncode(util.ConcatBuffers(util.Base64ToBytes(me), new Uint8Array(33))) + end })]);
  cases.push(["broken, with files and embeds", on(me), M({ content: util.PayloadEncode(util.ConcatBuffers(util.Base64ToBytes(me), new Uint8Array(33))) + end, embeds: [{ type: "rich" }], attachments: [{ filename: "a", url: "https://cdn.discordapp.com/a" }] })]);
  cases.push(["unknown key, secondary", { ...on(me), isSecondary: true }, M({ content: util.PayloadEncode(new Uint8Array(48).fill(7)) + end })]);
  cases.push(["unknown key, no author", on(me), M({ author: undefined, content: util.PayloadEncode(new Uint8Array(48).fill(7)) + end })]);
  cases.push(["extra text after", on(me), M({ content: await enc(me, "x") + end + " more" })]);
  cases.push(["too short", on(me), M({ content: "⠀⠁⠂" + end })]);
  cases.push(["reply to encrypted", on(me), M({ content: await enc(me, "r") + end, referenced_message: M({ id: "0", content: await enc(me, "orig") + end }) })]);
  cases.push(["plain reply to encrypted", on(me), M({ content: "plain", referenced_message: M({ id: "0", content: await enc(me, "orig") + end }) })]);
  cases.push(["ping words", { ...on(me), pingOn: "/cake/i" }, M({ content: await enc(me, "CAKE time") + end })]);
  cases.push(["ping words, plain", { ...on(me), pingOn: "/cake/i" }, M({ content: "Cake" })]);
  const sys = (t: string) => "```ml\n-----SYSTEM MESSAGE-----\n```" + t + "\n`𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵` ```yaml\n𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵\n```";
  for (const t of ["*type*: `DH KEY`", "*type*: `DH KEY`\n*dhKey*: `⠁`", "*type*: `DH RESPONSE`", "*type*: `PERSONAL KEY`\n*key*: `⠁`\n*personalKey*: `⠁`", "*type*: `KEY REQUEST`", "*type*: `KEY SHARE`\n*status*: `DENIED`", "*type*: `KEY SHARE`\n*status*: `NOT FOUND`", "*type*: `KEY SHARE`\n*status*: `ODD`", "*type*: `KEY SHARE`\n*status*: `OK`", "*type*: `WHAT`", "nothing"]) for (const [who, a] of [["theirs", "22"], ["mine", "11"]]) cases.push([`system ${t.replace(/\n/g, " ").slice(0, 60)} (${who})`, on(me), M({ channel_id: "900", author: { id: a, username: "u" + a, discriminator: "0" }, content: sys(t) })]);
  cases.push(["system outside a DM", on(me), M({ content: sys("*type*: `DH KEY`") })]);
  const pick = (m: any) => m && { content: m.content, embeds: (m.embeds ?? []), files: (m.attachments ?? []).map((a: any) => a.filename), mentions: (m.mentions ?? []).map((u: any) => u.id), everyone: m.mention_everyone, roles: m.mention_roles, reply: m.referenced_message?.content };
  for (const [name, over, message] of cases) {
    const w = world(), db = mk({ channels: {}, ...over });
    const o = await joinOld("11", "22", w.wire, structuredClone(db)), n = await joinNew("11", "22", w.wire, { ...tmp.state, db: structuredClone(db) });
    for (const p of [o, n]) p.dispatch({ type: "MESSAGE_CREATE", message: structuredClone(message) });
    await wait(60);
    const was = JSON.stringify(pick(o.seen.get("1"))), is = JSON.stringify(pick(n.seen.get("1")));
    // the new plugin also decrypts what a plain message replies to
    if (name === "plain reply to encrypted") ok(name, n.seen.get("1").content === "plain" && n.seen.get("1").referenced_message.content.endsWith(">orig"), is);
    else ok("the same: " + name, was === is, { was, is });
    o.close(); n.close();
  }
  // the same servers are never encrypted in; the old plugin goes by the server being looked at
  const listed = "430057166368407584", was = setting.channel;
  for (const guild_id of [listed, "9"]) {
    setting.channel = { id: "555", type: 0, guild_id, name: "gen" };
    const w = world(), db = { ...st.db, channels: { "555": { k: st.db.personalKeyHash, e: 1, l: 1, d: "x" } } };
    const o = await joinOld("11", "22", w.wire, structuredClone(db)), n = await joinNew("11", "22", w.wire, { ...st, db: structuredClone(db) });
    for (const p of [o, n]) { p.dispatch({ type: "CHANNEL_SELECT", channelId: "555", guildId: guild_id }); await wait(20); await p.say("hi", "555"); await wait(60); }
    const kinds = w.sent.map((m: any) => m.content === "hi" ? "plain" : /^[⠀-⣿]/.test(m.content) ? "encrypted" : m.content || "encrypted in an embed");
    ok(guild_id === listed ? "in a listed server both send plain texts" : "in another both encrypt",
        kinds.join() === (guild_id === listed ? "plain,plain" : "encrypted,encrypted"), kinds);
    o.close(); n.close();
  }
  setting.channel = was;
});
