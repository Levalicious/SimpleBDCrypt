/** The new plugin by itself: state, keys, sending, reading, files, the lock. */
import { checks, ok } from "./lib/check";
import { usePage, wait } from "./lib/page";
import { Store, Conflict, changed, after, fork, give, inDb, put, newSession, type Tx, type Db } from "../src/state";
import { Bus, type Context } from "../src/context";
import { create, open, openPlain, read, write, changePassword } from "../src/db";
import { saveKey, key, keyBytes, deleteKey, rotateKey, toggleTrusted, newPersonalKey } from "../src/keys";
import { configure } from "../src/channels";
import { handlers, hookReceive } from "../src/receive";
import { hookSend } from "../src/send";
import { plan } from "../src/send/plan";
import { startExchange, shareKey } from "../src/exchange";
import { encode, msg } from "../src/message";
import { encryptName } from "../src/files";
import { Gate } from "../src/gate";
import { addCommands } from "../src/console";
import { menuModel } from "../src/menu";
import { blacklisted } from "../src/channels";
import { readBlacklist, BLACKLIST } from "../src/blacklist";
import crypt from "../src/crypt";
import { util } from "../src/util";
const patcher = () => {
  const wrap = (m: any, f: string, w: any) => { const o = m[f]; m[f] = function (...a: any[]) { return w(this, a, o); }; };
  return { Patcher: {
    instead: (m: any, f: string, cb: any) => wrap(m, f, (s: any, a: any[], o: any) => cb(s, a, o)),
    after: (m: any, f: string, cb: any) => wrap(m, f, (s: any, a: any[], o: any) => { const r = o.apply(s, a); return cb(s, a, r) ?? r; }) } } as any;
};
const world = () => {
  const people: any = {}; let clock = Date.now() - 100000, n = 1000;
  const wire = (from: string, packet: any, cb: any) => {
    clock += 1000;
    if (packet.type === 0 && packet.message.content.length > 2000) { cb({ ok: false }); return; }
    const m = { id: String(n++), channel_id: "dm", content: packet.message.content, author: { id: from, username: from }, timestamp: new Date(clock).toISOString(), embeds: [], attachments: [] };
    sent.push(m); cb({ ok: true });
    for (const p of Object.values(people) as any[]) setTimeout(() => p.ctx.discord.dispatcher.dispatch({ type: "MESSAGE_CREATE", channelId: "dm", message: { ...m } }), 1);
  };
  const sent: any[] = [];
  const join = (id: string, other: string, state: any, opt: any = {}) => {
    const seen = new Map<string, any>(); const toasts: string[] = []; const asks: string[] = []; const failed: any[] = [];
    const events: any[] = []; const posts: any[] = []; const discord: any = {
      queue: { enqueue: (p: any, cb: any) => { if (opt.refuse?.(p)) { cb({ ok: false }); return; } wire(id, p, cb); } },
      dispatcher: { dispatch: (e: any) => { events.push(e); if (e.message) seen.set(e.message.id, { ...seen.get(e.message.id), ...e.message }); if (e.type === "MESSAGE_SEND_FAILED") failed.push(e); if (e.type === "LOAD_MESSAGES_SUCCESS") for (const m of e.messages) seen.set(m.id, m); } },
      users: { getUser: (i: string) => ({ id: i, username: i }), getCurrentUser: () => ({ id, username: id }) },
      channels: { getChannel: (c: string) => c === "dm" ? { id: "dm", type: 1, recipients: [other] } : c === "555" ? { id: "555", type: 0, guild_id: "9", name: "gen" } : undefined, getDMFromUserId: (u: string) => u === other ? "dm" : undefined },
      guilds: { getGuild: () => ({ id: "9", name: "G" }) }, selected: { getChannelId: () => "dm" }, relationships: { isFriend: () => opt.friend ?? true },
      permissions: { can: () => true }, privateChannels: { ensurePrivateChannel: async () => "dm" },
      cloudUpload: { prototype: { upload() { return "up"; }, buildOriginalMd5Headers(this: any) { return this._originalMd5 ? { md5: this._originalMd5 } : {}; }, uploadFileToCloud(this: any) { return this.item.file; } } }, cloudHelper: { getUploadPayload: (u: any) => ({ id: "1", filename: "plain", file_size: 1, title: u.clip?.name, original_content_type: u.mimeType }) },
      uploader: { prototype: { uploadFiles: async (u: any) => u } }, http: { post: async (r: any) => { posts.push(r); return "posted"; } }, messages: { getMessage: (c: string, m: string) => ({ id: m, channel_id: c }) }, actions: { _sendMessage: async () => "sent" },
    };
    const stop = new AbortController(); const saves: any[] = [];
    const store = new Store({ ...state, session: { ...state.session, channelId: "dm" } }, (d) => { saves.push(d); }, false);
    const ctx: Context = { store, discord, signal: stop.signal, bus: new Bus(), own: new WeakSet(), waiting: new Map(), encrypted: new Set(), followUps: new Map(), log: (...x) => opt.log && console.log(id, ...x), toast: (t) => { toasts.push(t); }, ask: async (t) => { asks.push(t); return opt.yes ?? true; } };
    const api = patcher(); const gate = new Gate(discord, opt.locked ? state.db : null, (...x) => opt.log && console.log(id, ...x), (t) => { toasts.push(t); }); hookSend(gate, api); hookReceive(gate, api); if (!opt.locked) gate.open(ctx);
    return people[id] = { gate, events, posts, ctx, seen, toasts, asks, failed, stop, saves, say: (t: string) => discord.queue.enqueue({ type: 0, message: { channelId: "dm", content: t, nonce: "n" } }, () => {}) };
  };
  return { join, sent };
};
usePage();
checks(async () => {
  // state
  const st = await create(""); const pw = await create("pass");
  ok("new database is complete", st.db.keys[st.db.personalKeyHash] && st.db.dhPublicKey && !st.db.isEncrypted && pw.db.isEncrypted);
  ok("a wrong password opens nothing, the right one does", (await open(pw.db, "no")) === null && (await open(pw.db, "pass")) !== null);
  const s = new Store(st, () => {}, false); const before = s.state;
  let ran = 0;
  await s.run((t) => t.then((tx) => after(changed(tx, inDb((d) => ({ ...d, pingOn: "x" }))), () => { ran++; })).then(() => { throw new Error("no"); })).catch(() => {});
  ok("a chain that fails changes nothing and has no effects", s.state === before && ran === 0);
  await s.run((t) => t.then((tx) => changed(tx, inDb((d) => ({ ...d, pingOn: "a" })))).then((tx) => changed(tx, () => { throw new Error("late"); }))).catch(() => {});
  ok("nor one whose later change throws", s.state === before);
  let tries = 0;
  await s.run((t) => t.then((tx) => { const mine = tx.state.db.pingOn; if (tries++ === 0) s.apply(inDb((d) => ({ ...d, pingOn: "other" }))); return changed(tx, inDb((d) => { if (d.pingOn !== mine) throw new Conflict(); return { ...d, pingOn: "mine" }; })); }));
  ok("a conflict runs the chain again", tries === 2 && s.db.pingOn === "mine");
  const order = await s.run((t) => t.then(fork([30, 5, 15].map((ms, i) => (tx: Tx<void>) => wait(ms).then(() => give(changed(tx, inDb((d) => ({ ...d, pingOn: (d.pingOn ?? "") + i }))), i))))));
  ok("forks join in the order listed", s.db.pingOn === "mine012" && order.join() === "0,1,2", s.db.pingOn);
  await s.run((t) => t.then((tx) => after(changed(tx, inDb((d) => ({ ...d, pingOn: "sent" }))), () => Promise.reject(new Error("x")), inDb((d) => ({ ...d, pingOn: "taken back" }))))).catch(() => {});
  ok("an effect that fails is taken back", s.db.pingOn === "taken back");
  // keys & password
  const ps = new Store(pw, () => {}, false); const kb = crypt.aes.getRandomBytes(32);
  const h = await ps.run((t) => t.then(saveKey(kb, 1, "grp")));
  ok("a saved key is encrypted and reads back", ps.db.keys[h].k !== util.BytesToBase64(kb) && util.BytesToBase64((await keyBytes(ps.state, h))!) === util.BytesToBase64(kb));
  const [, h2] = await Promise.all([ps.run((t) => t.then(changePassword("new"))), ps.run((t) => t.then(saveKey(crypt.aes.getRandomBytes(32), 1, "during")))]);
  const re = (await open(ps.db, "new"))!;
  const all = await Promise.all(Object.keys(re.db.keys).map(async (x) => util.BytesToBase64(await crypt.hash.sha512_128((await keyBytes(re, x))!)) === x));
  ok("a key saved while the password changes is not lost or broken", all.every(Boolean) && re.db.keys[h2] && all.length === 3, all);
  await ps.run((t) => t.then(changePassword(""))); const pl = openPlain(ps.db)!;
  ok("removing the password leaves readable keys", util.BytesToBase64((await keyBytes(pl, h))!) === util.BytesToBase64(kb) && !ps.db.dbPasswordHash);
  const back = await read(await (new Blob([await write(ps.db, true)])).arrayBuffer(), false);
  ok("a backup reads back the same", JSON.stringify(back) === JSON.stringify(ps.db));
  ok("a file that is no database is refused", await read(new TextEncoder().encode('{"a":1}').buffer as ArrayBuffer, false).then(() => false, () => true));
  ps.apply(configure({ channels: { getChannel: () => undefined } } as any, "c", { k: h })); ps.apply(toggleTrusted(h));
  ok("trust is stored under the key's own hash", ps.db.trustedKeys?.[h] === 1);
  await ps.run((t) => t.then(deleteKey(h)));
  ok("a deleted key's channel goes to the personal key", ps.db.channels.c.k === ps.db.personalKeyHash && !ps.db.keys[h] && !ps.db.trustedKeys);
  const day = 86400000; ps.apply(inDb((d) => ({ ...d, keyRotators: { [h2]: { interval: day, start: Date.now() - 3.5 * day, seed: h2 } } })));
  const rot = await ps.run((t) => t.then(rotateKey(h2, Date.now())));
  ok("rotation replaces the key and keeps rotating", rot && ps.db.keys[rot].d === "during 3" && ps.db.keys[h2].d === "Rotated during" && ps.db.keyRotators?.[rot], ps.db.keys);
  // exchange
  const w = world(); const A = w.join("alice", "bob", await create("a")), B = w.join("bob", "alice", await create(""));
  await startExchange(A.ctx, { id: "bob", username: "bob" }); await wait(300);
  const ak = A.ctx.store.db.channels.dm.k, bk = B.ctx.store.db.channels.dm.k;
  ok("an exchange ends with the same DM key on both sides", ak === bk && A.ctx.store.db.keys[ak]?.t === 2, [ak, bk]);
  ok("...and with each other's personal key", A.ctx.store.db.keys[B.ctx.store.db.personalKeyHash]?.t === 3 && B.ctx.store.db.keys[A.ctx.store.db.personalKeyHash]?.t === 3);
  ok("...and nobody waiting", !A.ctx.store.db.channels.dm.w && !B.ctx.store.db.channels.dm.w);
  ok("three messages did it", w.sent.length === 3, w.sent.map((m) => m.content.slice(0, 80)));
  for (const p of [A, B]) p.ctx.store.apply(configure(p.ctx.discord, "dm", { e: 1 }));
  await A.say("hello bob <3 ünï"); await wait(50);
  const last = w.sent.at(-1)!;
  ok("a text goes out encrypted", !last.content.includes("hello") && /^[⠀-⣿]/.test(last.content));
  ok("...and reads right on the other side", B.seen.get(last.id).content.endsWith(">hello bob <3 ünï"), B.seen.get(last.id));
  for (const t of ["NOENC: open", "NOENCRYPTION", ":NOENC: x", "ENC: y"]) { await A.say(t); await wait(20); const m = w.sent.at(-1)!; ok("lock on, nothing typed turns it off: " + t, /^[⠀-⣿]/.test(m.content) && B.seen.get(m.id).content.endsWith(">" + t), B.seen.get(m.id)?.content); }
  A.ctx.store.apply(configure(A.ctx.discord, "dm", { e: 0 }));
  for (const t of ["hi", "ENC: hi", ":ENC: hi", "<:ENC:1> hi", "NOENC: hi"]) { await A.say(t); ok("lock off, nothing typed turns it on: " + t, w.sent.at(-1)!.content === t, w.sent.at(-1)!.content); }
  const ed = async (id: string, t: string) => { let out: any; const q: any = A.ctx.discord.queue; await q.enqueue({ type: 1, message: { channelId: "dm", messageId: id, content: t } }, () => {}); return w.sent.at(-1)!.content; };
  const encId = w.sent.find((m) => /^[⠀-⣿]/.test(m.content))!.id, plainId = w.sent.at(-1)!.id;
  ok("lock off, an encrypted message's edit stays encrypted, without its mark too", /^[⠀-⣿]/.test(await ed(encId, "changed")) && /^[⠀-⣿]/.test(await ed(encId, ":ENC: changed")));
  ok("...and the mark is not part of the text", await (async () => { await ed(encId, "<:ENC_x:1>" + "only this"); await wait(20); return B.seen.get(w.sent.at(-1)!.id).content.endsWith(">only this") && !B.seen.get(w.sent.at(-1)!.id).content.includes("ENC_x"); })());
  ok("...a plain one's stays plain", await ed(plainId, "plain still") === "plain still");
  A.ctx.store.apply(configure(A.ctx.discord, "dm", { e: 1 }));
  const cnt = w.sent.length; await A.say(Array.from({ length: 1900 }, () => String.fromCodePoint(0x4e00 + Math.floor(Math.random() * 20000))).join("")).catch(() => {}); await wait(20);
  ok("what cannot be encrypted is not sent at all", w.sent.length === cnt && A.toasts.length === 1 && A.failed.length === 1, [w.sent.length, cnt, A.toasts]);
  // group key share
  const g = await A.ctx.store.run((t: any) => t.then(saveKey(crypt.aes.getRandomBytes(32), 1, "Group <#g>")));
  A.ctx.store.apply(configure(A.ctx.discord, "555", { k: g }));
  await shareKey(A.ctx, g, "dm"); await wait(100);
  ok("a shared group key arrives with its channel", B.ctx.store.db.keys[g]?.t === 1 && B.ctx.store.db.channels["555"]?.k === g);
  // unknown key -> obtained and decrypted
  const g2 = await A.ctx.store.run((t: any) => t.then(saveKey(crypt.aes.getRandomBytes(32), 1, "second")));
  const enc = await encode((await key(A.ctx.store.state, g2))!, g2, "found you");
  const um = { id: "77", channel_id: "555", content: enc, author: { id: "alice", username: "alice" }, timestamp: new Date().toISOString(), embeds: [], attachments: [] };
  B.ctx.discord.dispatcher.dispatch({ type: "MESSAGE_CREATE", message: um }); await wait(600);
  ok("a message under a missing key gets the key and is read", B.seen.get("77")?.content.endsWith(">found you"), B.seen.get("77"));
  // batch
  const many = await Promise.all(Array.from({ length: 50 }, async (_, i) => ({ ...um, id: "b" + i, content: await encode((await key(A.ctx.store.state, g2))!, g2, "n" + i), referenced_message: i === 1 ? um : null })));
  many.splice(10, 0, { ...um, id: "plain", content: "just text" } as any);
  await B.ctx.discord.dispatcher.dispatch({ type: "LOAD_MESSAGES_SUCCESS", channelId: "555", messages: many });
  ok("fifty at once, in order, and plain ones left alone", many.every((m) => m.id === "plain" ? B.seen.get("plain").content === "just text" : B.seen.get(m.id).content.endsWith(">n" + m.id.slice(1))));
  ok("...and the message replied to", B.seen.get("b1").referenced_message.content.endsWith(">found you"));
  ok("the event's own messages were not touched", many[0].content.startsWith("⠀") || /^[⠀-⣿]/.test(many[0].content));
  // rollback on refused send
  const w2 = world(); const C = w2.join("carl", "dora", await create(""), { refuse: () => true });
  const r = await startExchange(C.ctx, { id: "dora", username: "dora" }).then(() => "ok", () => "refused");
  ok("an exchange Discord refuses is taken back", r === "refused" && !C.ctx.store.db.channels.dm?.w && !C.ctx.store.session.whitelist.dora, C.ctx.store.db.channels);
  // tampered
  const w3 = world(); const D = w3.join("d", "e", await create("")); const n0 = Object.keys(D.ctx.store.db.keys).length;
  D.ctx.discord.dispatcher.dispatch({ type: "MESSAGE_CREATE", message: { ...um, id: "x1", channel_id: "dm", author: { id: "e", username: "e" }, content: "```ml\n-----SYSTEM MESSAGE-----\n```*type*: `DH RESPONSE`\n*dhKey*: `⠁⠂`\n*personalKey*: `⠁`\n`𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵` ```yaml\n𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵\n```" } }); await wait(60);
  ok("a broken system message says so and saves no key", D.seen.get("x1").content.includes("UNKNOWN FORMAT") && Object.keys(D.ctx.store.db.keys).length === n0, D.seen.get("x1"));
  // strangers
  const w4 = world(); const E = w4.join("ed", "flo", await create(""), { friend: false, yes: false }), F = w4.join("flo", "ed", await create(""));
  await startExchange(F.ctx, { id: "ed", username: "ed" }); await wait(100);
  ok("a stranger's exchange is asked about, and no means no", E.asks.length === 1 && !E.ctx.store.db.channels.dm?.w && Object.keys(E.ctx.store.db.keys).length === 1, [E.asks, E.ctx.store.db.channels]);
  // files
  const up: any = Object.create(A.ctx.discord.cloudUpload.prototype); Object.assign(up, { channelId: "dm", filename: "secret.txt", item: { file: new File(["abc"], "secret.txt") } });
  await up.upload(); ok("a file is encrypted before it goes up", up.ENCRYPTED_FILE && !up.ENCRYPTED_FILE.name.includes("secret") && up.uploadFileToCloud() === up.ENCRYPTED_FILE && A.ctx.discord.cloudHelper.getUploadPayload(up).filename === up.ENCRYPTED_FILE.name);
  const dk = (await key(B.ctx.store.state, bk))!;
  ok("...and opens on the other side", await crypt.aes.decryptString(dk, util.Base64urlToBytes(up.ENCRYPTED_FILE.name)) === "secret.txt" && new TextDecoder().decode(await crypt.aes.decrypt(dk, await up.ENCRYPTED_FILE.arrayBuffer())) === "abc");
  const raw: any = { channelId: "dm", filename: "p.txt", item: { file: new File(["p"], "p.txt") } };
  ok("a file that is not encrypted is refused", await A.ctx.discord.uploader.prototype.uploadFiles([raw]).then(() => false, () => true));
  ok("scheduled messages are refused", await A.ctx.discord.actions._sendMessage("dm", { content: "x" }, { scheduledTimestamp: 1 }) === undefined);
  const bytes256 = Uint8Array.from({ length: 256 }, (_, i) => i);
  ok("every byte survives as text", Buffer.from(util.PayloadDecode(util.PayloadEncode(bytes256))).equals(Buffer.from(bytes256)) && util.PayloadDecode("").length === 0);
  ok("old vectors", await msg.readMessage(new Uint8Array(32).fill(1), "⡜⣨⡮⣻⡵⣺⡎⠬⡁⠏⡆⣡⡭⣩⣶⢬⠂⠂⠂⠂⠂⠂⠂⠂⠂⠂⠂⠂⠂⠂⠂⠂⠠⡮⣘⡿⢾⢈⢼⠜⣙⣍⢛⣖⢠⣆⣛⡫⢹⢟⣭⣊⣟⢂⠶⠨⣧⠼⢛⣨⠫⣚⠫⠊ `𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵`") === "hello from an old message");
  const pic: any = Object.create(A.ctx.discord.cloudUpload.prototype); Object.assign(pic, { channelId: "dm", filename: "me.png", description: "alt text", clip: { name: "clip" }, mimeType: "image/png", _originalMd5: "abc", allowOptimization: true, currentSize: 3, spoiler: true, item: { file: new File(["abc"], "me.png") } });
  await pic.upload(); pic._originalMd5 = "late"; const pay = A.ctx.discord.cloudHelper.getUploadPayload(pic);
  ok("nothing about the plain file is told", !pay.title && !pay.original_content_type && Object.keys(pic.buildOriginalMd5Headers()).length === 0 && pic.allowOptimization === false && pic.currentSize === pic.ENCRYPTED_FILE.size, [pay, pic]);
  await A.ctx.discord.uploader.prototype.uploadFiles([pic]);
  ok("...nor when it is sent", !pic.description && !pic.clip && !pic.mimeType && pic.filename === pic.ENCRYPTED_FILE.name && !pic.spoiler);
  ok("...and the name keeps that it is a spoiler", (await crypt.aes.decryptString(dk, util.Base64urlToBytes(pic.ENCRYPTED_FILE.name))) === "SPOILER_me.png");
  ok("a message with it is sent", await A.ctx.discord.actions._sendMessage("dm", { content: "x" }, { attachmentsToUpload: [pic] }) === "sent");
  ok("a voice message is refused", await A.ctx.discord.actions._sendMessage("dm", { content: "" }, { flags: 8192, attachmentsToUpload: [pic] }) === undefined);
  ok("one with a file that is not encrypted is refused", await A.ctx.discord.actions._sendMessage("dm", { content: "x" }, { attachmentsToUpload: [raw] }) === undefined);
  A.events.length = 0; await A.ctx.discord.actions._sendMessage("dm", { content: "my text" }, { poll: {}, messageReference: { channel_id: "dm", message_id: "5" } }); await wait(5);
  ok("what is refused is put back: text and reply", A.events.some((e: any) => e.type === "DRAFT_SAVE" && e.draft === "my text") && A.events.some((e: any) => e.type === "CREATE_PENDING_REPLY" && e.message.id === "5"), A.events);
  A.ctx.store.apply(configure(A.ctx.discord, "555", { e: 1 }));
  ok("a forum post in an encrypted channel is refused", await A.ctx.discord.http.post({ url: "/channels/555/threads?use_nested_fields=true", body: { message: { content: "hi" } } }).then(() => false, () => true) && A.posts.length === 0);
  ok("...and others are let through", await A.ctx.discord.http.post({ url: "/channels/556/threads", body: { message: { content: "hi" } } }) === "posted");
  const em = { ...um, id: "p1" };
  await B.ctx.discord.dispatcher.dispatch({ type: "LOAD_PINNED_MESSAGES_SUCCESS", channelId: "555", pins: [{ pinned_at: "x", message: em }] });
  const pe = B.events.filter((e: any) => e.type === "LOAD_PINNED_MESSAGES_SUCCESS").at(-1); ok("pinned messages are read", pe.pins[0].message.content.endsWith(">found you") && pe.pins[0].pinned_at === "x", pe);
  await B.ctx.discord.dispatcher.dispatch({ type: "SEARCH_MESSAGES_SUCCESS", data: [{ id: "s", messages: [[em], [{ ...em, id: "p2", content: "plain" }]] }] });
  const se = B.events.filter((e: any) => e.type === "SEARCH_MESSAGES_SUCCESS").at(-1); ok("search results are read", se.data[0].messages[0][0].content.endsWith(">found you") && se.data[0].messages[1][0].content === "plain" && se.data[0].id === "s", se);
  ok("nothing the plugin redraws is marked edited", B.events.filter((e: any) => e.type === "MESSAGE_UPDATE").every((e: any) => !e.message.edited_timestamp));
  // locked
  const ls = await create("pw"); const lw = world();
  const lock = { ...ls, db: { ...ls.db, channels: { dm: { k: ls.db.personalKeyHash, e: 1, l: 1 } } } };
  const L = lw.join("lee", "mo", lock, { locked: true });
  await L.say("secret"); ok("locked, an encrypted channel sends nothing", lw.sent.length === 0 && L.toasts.length === 1 && L.failed.length === 1);
  const lf: any = Object.create(L.ctx.discord.cloudUpload.prototype); Object.assign(lf, { channelId: "dm", filename: "f.txt", item: { file: new File(["abc"], "f.txt") } });
  ok("...nor uploads", await lf.upload() === undefined && !lf.ENCRYPTED_FILE);
  L.ctx.discord.dispatcher.dispatch({ type: "MESSAGE_CREATE", message: { ...um, id: "h1", channel_id: "other", content: enc } }); const n1 = L.toasts.length; await L.ctx.discord.queue.enqueue({ type: 1, message: { channelId: "other", messageId: "h1", content: "x" } }, () => {}); ok("...nor edits an encrypted message anywhere", lw.sent.length === 0 && L.toasts.length === n1 + 1);
  await L.ctx.discord.queue.enqueue({ type: 0, message: { channelId: "other", content: "hi" } }, () => {}); ok("...and other channels work", lw.sent.length === 1);
  const own = await encode((await key(lock, lock.db.personalKeyHash))!, lock.db.personalKeyHash, "waited");
  L.ctx.discord.dispatcher.dispatch({ type: "MESSAGE_CREATE", message: { ...um, id: "w1", channel_id: "dm", author: { id: "lee", username: "lee" }, content: own } });
  L.ctx.discord.dispatcher.dispatch({ type: "MESSAGE_CREATE", message: { ...um, id: "w2", channel_id: "dm", content: "plain" } }); await wait(10);
  ok("...encrypted messages wait, plain ones do not", !L.seen.has("w1") && L.seen.get("w2").content === "plain");
  L.gate.open(L.ctx); await wait(30); ok("unlocked, they are read", L.seen.get("w1")?.content.endsWith(">waited"), L.seen.get("w1"));
  await L.say("now"); await wait(10); ok("...and sending is encrypted", /^[⠀-⣿]/.test(lw.sent.at(-1)!.content));
  const G = world().join("gil", "hal", lock, { locked: true }); G.gate.giveUp(); await G.say("secret");
  ok("not unlocked at all, an encrypted channel still sends nothing", G.toasts.length === 1);
  // ...and the servers known to ban for encryption: 1 never encrypts, so there is nothing to wait for
  for (const rule of [0, 1, 2] as const) for (const over of ["locked", "not unlocked at all"]) {
    const T = `${over}, ${["a server not listed", "a server that never encrypts", "a listed server that does"][rule]}: `, free = rule === 1;
    const state = { ...ls, db: { ...ls.db, channels: { "555": lock.db.channels.dm, "404": lock.db.channels.dm, dm: lock.db.channels.dm } } };
    if (rule) (BLACKLIST as any)["9"] = rule;
    const bw = world(), P = bw.join("rae", "sam", state, { locked: true }), { queue, http, actions, cloudUpload, uploader, dispatcher } = P.ctx.discord;
    if (over !== "locked") P.gate.giveUp();
    const send = (channelId: string, over: any = {}, type = 0) => queue.enqueue({ type, message: { channelId, content: "hi", nonce: "n", ...over } }, () => {});
    await send("555"); ok(T + (free ? "a text is sent as it is" : "no text is sent"), free ? bw.sent[0]?.content === "hi" && P.toasts.length === 0 : bw.sent.length === 0 && P.toasts.length === 1, P.toasts);
    const n = bw.sent.length;
    await send("dm"); await send("404"); ok(T + "elsewhere, or where the server is not known, nothing is sent", bw.sent.length === n);
    const file = () => Object.assign(Object.create(cloudUpload.prototype), { channelId: "555", filename: "f.txt", item: { file: new File(["abc"], "f.txt") } });
    ok(T + (free ? "a file goes up" : "no file goes up"), (await file().upload() === "up") === free);
    ok(T + (free ? "files are sent" : "no files are sent"), await Object.create(uploader.prototype).uploadFiles([file()]).then(() => true, () => false) === free);
    ok(T + (free ? "a poll is sent" : "no poll is sent"), (await actions._sendMessage("555", { content: "x" }, { poll: {} }) === "sent") === free);
    ok(T + (free ? "a forum post is sent" : "no forum post is sent"), await http.post({ url: "/channels/555/threads", body: { message: { content: "x" } } }).then(() => true, () => false) === free);
    const m = bw.sent.length; dispatcher.dispatch({ type: "MESSAGE_CREATE", message: { ...um, id: "hb", channel_id: "555", content: enc } });
    await send("555", { messageId: "hb" }, 1); await send("555", { messageId: "x1", content: "<:ENC:1>⁣x" }, 1);
    const edits = bw.sent.slice(m).map((x: any) => x.content).join();
    ok(T + "an encrypted message is not edited", edits === "", edits);
    delete (BLACKLIST as any)["9"];
  }
  // lists and commands
  ok("the blacklist file is read", JSON.stringify(readBlacklist("430 owner\n703E x\nfoo")) === '{"430":1,"703":2}');
  ok("...and the built-in one is used", BLACKLIST["430057166368407584"] === 1 && blacklisted(st, "703223547039842324") === 1 && blacklisted(st, "1") === 0);
  // servers known to ban for encryption: 1 never encrypts, 2 does
  for (const rule of [0, 1, 2] as const) {
    const T = ["a server not listed: ", "a server that never encrypts: ", "a listed server that does: "][rule], on = rule !== 1;
    const state = { ...st, session: { ...st.session, blacklist: rule ? { "9": rule } : {} }, db: { ...st.db, channels: { "555": { k: st.db.personalKeyHash, e: 1, l: 1 }, dm: { k: st.db.personalKeyHash, e: 1, l: 1 } } } };
    const bw = world(), P = bw.join("pat", "quinn", state), { queue, http, cloudUpload, uploader } = P.ctx.discord;
    const send = (channelId: string, over: any = {}, type = 0) => queue.enqueue({ type, message: { channelId, content: "hi", nonce: "n", ...over } }, () => {});
    const last = () => bw.sent.at(-1)!.content;
    await send("555"); ok(T + (on ? "a text is encrypted" : "a text is sent as it is"), on ? /^[⠀-⣿]/.test(last()) : last() === "hi", last());
    await send("dm"); ok(T + "elsewhere the lock still counts", /^[⠀-⣿]/.test(last()), last());
    const file = () => Object.assign(Object.create(cloudUpload.prototype), { channelId: "555", filename: "f.txt", item: { file: new File(["abc"], "f.txt") } });
    const up = file(); await up.upload(); ok(T + (on ? "a file is encrypted" : "a file goes up as it is"), !!up.ENCRYPTED_FILE === on);
    const loose = await Object.create(uploader.prototype).uploadFiles([file()]).then(() => true, () => false);
    ok(T + (on ? "a file added before the lock is stopped" : "no file is stopped"), loose === !on);
    const post = await http.post({ url: "/channels/555/threads", body: { message: { content: "x" } } }).then(() => true, () => false);
    ok(T + (on ? "a forum post is stopped" : "a forum post is not"), post === !on);
    P.ctx.encrypted.add("77"); await send("555", { messageId: "77" }, 1); const edit = bw.sent.at(-1)!.content;
    ok(T + "a message that was encrypted stays so when edited", /^[⠀-⣿]/.test(edit), edit);
    P.ctx.store.apply((x: any) => ({ ...x, session: { ...x.session, channelId: "555" } }));
    const menu = menuModel(P.ctx, async () => null);
    ok(T + "the lock button shows it", menu.encrypting() === on);
    menu.toggle(); ok(T + (on ? "the lock button works" : "the lock button does nothing"), P.ctx.store.db.channels["555"].e === (on ? 0 : 1));
  }
  (globalThis as any).window = globalThis; addCommands(A.ctx); const W: any = globalThis;
  W.SdcSetPingOn("/hey/i"); ok("SdcSetPingOn", A.ctx.store.db.pingOn === "/hey/i"); W.SdcSetPingOn(); ok("...and off", !A.ctx.store.db.pingOn);
  A.ctx.store.apply(configure(A.ctx.discord, "555", { k: g })); A.ctx.store.apply((x: any) => ({ ...x, session: { ...x.session, channelId: "555" } }));
  W.SdcSetKeyRotation(7); ok("SdcSetKeyRotation", A.ctx.store.db.keyRotators?.[g]?.interval === 7 * day); W.SdcSetKeyRotation(0); ok("...and off", !A.ctx.store.db.keyRotators);
  await W.SdcClearKeys((k: any) => k.descriptor === "second"); ok("SdcClearKeys", !A.ctx.store.db.keys[g2] && A.ctx.store.db.keys[g]);
  W.SdcClearChannels((c: any) => c.descriptor.includes("#gen")); ok("SdcClearChannels", !A.ctx.store.db.channels["555"] && A.ctx.store.db.channels.dm, Object.keys(A.ctx.store.db.channels));
  await wait(50); const sv = A.saves.length; ok("changes are saved", sv > 0);
  A.stop.abort(new Error("stop")); A.ctx.store.close(); ok("the commands are gone after a stop", W.SdcSetPingOn === undefined);
});
