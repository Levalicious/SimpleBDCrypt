/** What key-exchange messages change, send and tell, one rule at a time. */
import { Store } from "../src/state";
import { Bus, type Context } from "../src/context";
import { create } from "../src/db";
import { configure } from "../src/channels";
import { saveKey, toggleTrusted, unlock } from "../src/keys";
import { handleSystem, obtainKey, shareKey, startExchange } from "../src/exchange";
import { property } from "../src/message";
import crypt from "../src/crypt";
import { util } from "../src/util";
import { checks, ok } from "./lib/check";
import { usePage, wait } from "./lib/page";

const THEM = "2", DM = "900", OLD = "501", NEW = "502", OTHER = "503";
const them = { id: THEM, username: "two" };
const key32 = () => crypt.aes.getRandomBytes(32);

interface Options { refuse?: boolean; stranger?: boolean; no?: boolean; noDm?: boolean }

/** Someone whose Discord does what `o` says, and what came of it, in order. */
const person = async (o: Options = {}) => {
    const log: string[] = [], sent: string[] = [], asked: string[] = [];
    const store = new Store(await create(""), () => {}, false);
    const bus = new Bus(), fire = bus.fire.bind(bus);
    bus.fire = (topic, key) => { log.push(`${topic} ${key}`); fire(topic, key); };
    const discord: any = {
        queue: { enqueue: (packet: any, done: any) => {
            sent.push(packet.message.content);
            log.push("send " + property("type", packet.message.content));
            setTimeout(() => done({ ok: !o.refuse }), 1);
        } },
        users: { getUser: (id: string) => ({ id, username: "u" + id }), getCurrentUser: () => ({ id: "1", username: "me" }) },
        channels: {
            getChannel: (id: string) => id === DM ? { id, type: 1, recipients: [THEM] }
                : [OLD, NEW, OTHER].includes(id) ? { id, type: 0, guild_id: "9", name: id } : undefined,
            getDMFromUserId: () => o.noDm ? undefined : DM,
        },
        guilds: { getGuild: () => ({ id: "9", name: "G" }) },
        relationships: { isFriend: () => !o.stranger },
        privateChannels: { ensurePrivateChannel: async () => DM },
    };
    const stop = new AbortController();
    const ctx: Context = {
        store, discord, bus, signal: stop.signal, own: new WeakSet(), waiting: new Map(), followUps: new Map(), encrypted: new Set(),
        log: () => {}, toast: () => {}, ask: async (text) => { asked.push(text); return !o.no; },
    };
    const add = (bytes: Uint8Array<ArrayBuffer>, t: 1 | 2 | 3, d: string, hidden = 0) => store.run((s) => s.then(saveKey(bytes, t, d, hidden)));
    let time = Date.now() - 1000000;
    return {
        ctx, store, log, sent, asked, add,
        get dm() { return store.db.channels[DM]; },
        get let() { return store.session.whitelist[THEM] === true; },
        set: (id: string, over: object) => store.apply(configure(discord, id, over)),
        allow: () => store.apply((s) => ({ ...s, session: { ...s.session, whitelist: { [THEM]: true } } })),
        /** A DM whose key both have. */
        dmKey: async (trusted = false) => {
            const bytes = key32(), hash = await add(bytes, 2, "DM");
            store.apply(configure(discord, DM, { k: hash }));
            if (trusted) store.apply(toggleTrusted(hash));
            return { hash, key: await crypt.aes.importKey(bytes) };
        },
        bytesOf: async (hash: string) => new Uint8Array(await unlock(store.state, store.db.keys[hash].k)),
        /** They say this. Gives what it reads as, before and after it is dealt with. */
        hear: async (fields: string[], over: any = {}) => {
            const handled = handleSystem(ctx, {
                id: "m", channel_id: over.channel ?? DM, author: { id: over.from ?? THEM, username: "two" },
                timestamp: new Date(over.time ?? (time += 1000)).toISOString(),
            }, fields.join("\n"), (hash) => log.push("key " + hash));
            return handled && [handled.content, await handled.done] as const;
        },
        close: () => { stop.abort(new Error("over")); store.close(); },
    };
};
type Person = Awaited<ReturnType<typeof person>>;

const f = (name: string, value: string) => `*${name}*: \`${value}\``;
const b = (name: string, bytes: any) => f(name, util.PayloadEncode(bytes));
const bytesIn = (name: string, text: string) => util.PayloadDecode(property(name, text)!);
const same = (x: ArrayBufferLike | Uint8Array, y: ArrayBufferLike | Uint8Array) =>
    Buffer.from(x as any).equals(Buffer.from(y as any));

/** The other side of an exchange. */
const peer = async (a: Person) => {
    const pair = await crypt.dh.generateKeys();
    const mine = await crypt.dh.importPublicKey(util.Base64ToBytes(a.store.db.dhPublicKey));
    const secret = await crypt.dh.getSecret(pair.privateKey, mine);
    const hash = util.BytesToBase64(await crypt.hash.sha512_128(secret));
    return { pub: await crypt.dh.exportPublicKey(pair.publicKey), hash, key: await crypt.aes.importKey(secret) };
};
const share = (under: string, data: any, type: string, ...more: string[]) => [
    f("type", "KEY SHARE"), f("status", "OK"), b("key", util.Base64ToBytes(under)), b("sharedKey", data), f("keyType", type), f("keyDescriptor", "given"), ...more,
];
const hashOf = async (bytes: Uint8Array<ArrayBuffer>) => util.BytesToBase64(await crypt.hash.sha512_128(bytes));

usePage();
checks(async () => {
    // --- starting -----------------------------------------------------------
    {
        const a = await person();
        ok("starting says so", await startExchange(a.ctx, them) === "started" && a.log.join() === "send DH KEY", a.log);
        ok("...with one's public key", same(bytesIn("dhKey", a.sent[0]), util.Base64ToBytes(a.store.db.dhPublicKey)));
        ok("...waits, and lets the answer in", a.dm?.w === 1 && a.let);
        ok("no exchange with oneself", await startExchange(a.ctx, { id: "1", username: "me" }) === "no" && a.sent.length === 1);
        a.close();
    }
    {
        const a = await person({ refuse: true });
        ok("a refused start fails", await startExchange(a.ctx, them).then(() => false, () => true));
        ok("...and is taken back", a.dm?.w === undefined && !a.let);
        a.close();
    }
    {
        const a = await person({ noDm: true });
        ok("a DM is made if there is none", await startExchange(a.ctx, them) === "started" && a.dm?.w === 1);
        a.close();
    }
    {
        const a = await person({ stranger: true, no: true }), cause = { messageId: "m", keyHash: "K" };
        ok("a stranger's message asks first", await startExchange(a.ctx, them, cause) === "no" && a.asked.length === 1 && a.sent.length === 0);
        ok("...and not again after a no", await startExchange(a.ctx, them, cause) === "no" && a.asked.length === 1);
        ok("starting it oneself asks nothing", await startExchange(a.ctx, them) === "started" && a.asked.length === 1);
        a.close();
    }
    {
        const a = await person();
        a.set(DM, { s: 5 });
        ok("no second exchange because of a message", await startExchange(a.ctx, them, { messageId: "m", keyHash: "K" }) === "already" && a.sent.length === 0);
        a.close();
    }

    // --- DH KEY ----------------------------------------------------------------
    {
        const a = await person(), p = await peer(a);
        const reads = await a.hear([f("type", "DH KEY"), b("dhKey", p.pub)]);
        ok("DH KEY: the agreed key is the DM's", a.dm.k === p.hash && a.store.db.keys[p.hash]?.t === 2 && a.store.db.keys[p.hash].d === "DM key with <@2>", a.dm);
        ok("...it is told before the answer is sent", a.log.join() === [`keyShared ${p.hash}`, `key ${p.hash}`, "send DH RESPONSE"].join(), a.log);
        ok("...the answer has both keys", same(bytesIn("dhKey", a.sent[0]), util.Base64ToBytes(a.store.db.dhPublicKey))
            && same(await crypt.aes.decrypt(p.key, bytesIn("personalKey", a.sent[0])), await a.bytesOf(a.store.db.personalKeyHash)));
        ok("...their personal key is waited for", a.dm.w === 1);
        ok("...the message reads as before", reads?.[0].startsWith("💻") && reads[1] === null, reads);
        a.close();
    }
    {
        const a = await person({ refuse: true }), p = await peer(a);
        const reads = await a.hear([f("type", "DH KEY"), b("dhKey", p.pub)]);
        ok("DH KEY, answer refused: not waiting", a.dm.w === undefined && a.dm.k === p.hash, a.dm);
        ok("...and the message says it failed", reads?.[1]?.includes("UNKNOWN FORMAT"), reads);
        a.close();
    }
    {
        const a = await person({ stranger: true, no: true }), p = await peer(a);
        const reads = await a.hear([f("type", "DH KEY"), b("dhKey", p.pub)]);
        ok("a stranger's DH KEY refused does nothing", reads?.[0].includes("BLOCKED") && reads[1] === null && a.sent.length === 0 && !a.let && a.asked.length === 1, reads);
        a.close();
        const c = await person({ stranger: true }), q = await peer(c);
        const yes = await c.hear([f("type", "DH KEY"), b("dhKey", q.pub)]);
        ok("...accepted it is answered, and then readable", yes?.[0].includes("BLOCKED") && yes[1]?.startsWith("💻") && c.sent.length === 1 && c.let, yes);
        c.close();
    }

    // --- DH RESPONSE ---------------------------------------------------------------
    {
        const a = await person(), p = await peer(a), theirs = key32(), personal = await hashOf(theirs);
        a.set(DM, { w: 1 });
        await a.hear([f("type", "DH RESPONSE"), b("dhKey", p.pub), b("personalKey", await crypt.aes.encrypt(p.key, theirs))]);
        ok("DH RESPONSE: both keys are kept", a.dm.k === p.hash && a.store.db.keys[personal]?.t === 3 && a.store.db.keys[personal].d === "<@2>'s personal key" && same(await a.bytesOf(personal), theirs));
        ok("...told, answered, and only then over", a.log.join() === [`keyShared ${p.hash}`, `key ${p.hash}`, `keyShared ${personal}`, `key ${personal}`, "send PERSONAL KEY", "exchanged 2"].join(), a.log);
        ok("...the answer is under the agreed key", util.BytesToBase64(bytesIn("key", a.sent[0])) === p.hash
            && same(await crypt.aes.decrypt(p.key, bytesIn("personalKey", a.sent[0])), await a.bytesOf(a.store.db.personalKeyHash)));
        ok("...nothing is waited for", a.dm.w === undefined);
        a.close();
    }
    {
        const a = await person({ refuse: true }), p = await peer(a);
        await a.hear([f("type", "DH RESPONSE"), b("dhKey", p.pub), b("personalKey", await crypt.aes.encrypt(p.key, key32()))]);
        ok("DH RESPONSE, answer refused: not over", !a.log.includes("exchanged 2") && a.log.at(-1) === "send PERSONAL KEY", a.log);
        a.close();
    }
    {
        const a = await person(), p = await peer(a), keys = Object.keys(a.store.db.keys).length;
        const reads = await a.hear([f("type", "DH RESPONSE"), b("dhKey", p.pub), b("personalKey", await crypt.aes.encrypt(p.key, new Uint8Array(7)))]);
        ok("DH RESPONSE with a bad key changes nothing", reads?.[1]?.includes("UNKNOWN FORMAT") && Object.keys(a.store.db.keys).length === keys && a.dm.k !== p.hash && a.log.length === 0, a.log);
        a.close();
    }

    // --- PERSONAL KEY ------------------------------------------------------------------
    {
        const a = await person(), d = await a.dmKey(), theirs = key32(), personal = await hashOf(theirs);
        a.set(DM, { w: 1 }); a.allow();
        await a.hear([f("type", "PERSONAL KEY"), b("key", util.Base64ToBytes(d.hash)), b("personalKey", await crypt.aes.encrypt(d.key, theirs))]);
        ok("PERSONAL KEY: kept, told, over", a.store.db.keys[personal]?.t === 3 && a.log.join() === [`keyShared ${personal}`, `key ${personal}`, "exchanged 2"].join(), a.log);
        ok("...nothing more is let in or waited for", a.dm.w === undefined && !a.let);
        const reads = await a.hear([f("type", "PERSONAL KEY"), b("key", new Uint8Array(16)), b("personalKey", new Uint8Array(64))]);
        ok("...under a key that is missing: it says so", reads?.[1]?.includes("UNKNOWN KEY"), reads);
        a.close();
    }

    // --- KEY SHARE -------------------------------------------------------------------------
    for (const trusted of [false, true]) {
        const a = await person(), d = await a.dmKey(trusted), bytes = key32(), hash = await hashOf(bytes);
        const group = await a.add(key32(), 1, "a group");
        a.set(OLD, { k: group }); a.set(OTHER, {}); a.set(DM, { w: 1 }); a.allow();
        const before = a.store.db.channels[OTHER].k, T = trusted ? "trusted" : "not trusted";
        await a.hear(share(d.hash, await crypt.aes.encrypt(d.key, bytes), "GROUP", f("sharedChannels", JSON.stringify([OLD, NEW, OTHER, "bad", 7]))));
        ok(`KEY SHARE, ${T}: kept and told`, a.store.db.keys[hash]?.t === 1 && a.store.db.keys[hash].d === "given" && a.store.db.keys[hash].h === 0 && a.log.join() === [`keyShared ${hash}`, `key ${hash}`].join(), a.log);
        ok("...a new channel gets it", a.store.db.channels[NEW]?.k === hash);
        ok("...one with a group key only from someone trusted", a.store.db.channels[OLD].k === (trusted ? hash : group));
        ok("...one with a personal key never", a.store.db.channels[OTHER].k === before);
        ok("...and no other", Object.keys(a.store.db.channels).sort().join() === [DM, OLD, NEW, OTHER].sort().join(), Object.keys(a.store.db.channels));
        ok("...nothing more is let in or waited for", a.dm.w === undefined && !a.let);
        a.close();
    }
    {
        const a = await person(), d = await a.dmKey(), hidden = key32(), personal = key32(), seal = async (x: any) => await crypt.aes.encrypt(d.key, x);
        await a.hear(share(d.hash, await seal(hidden), "GROUP", f("keyHidden", "YES")));
        ok("KEY SHARE: a hidden key stays hidden", a.store.db.keys[await hashOf(hidden)]?.h === 1);
        await a.hear(share(d.hash, await seal(personal), "PERSONAL", f("sharedChannels", `["${NEW}"]`)));
        const got = a.store.db.keys[await hashOf(personal)];
        ok("...a personal one says whose it is, and takes no channels", got?.t === 3 && got.d === "given by <@2>" && !a.store.db.channels[NEW], got);
        ok("...of a kind there is not: unreadable", (await a.hear(share(d.hash, await seal(key32()), "ODD")))?.[1]?.includes("UNKNOWN FORMAT"));
        const keys = Object.keys(a.store.db.keys).length;
        await a.hear([f("type", "KEY SHARE"), f("status", "DENIED")]);
        await a.hear(share(d.hash, await seal(key32()), "GROUP"), { time: 5 });
        await a.hear(share(d.hash, await seal(key32()), "GROUP"), { from: "1" });
        ok("...denied, late, or one's own: ignored", Object.keys(a.store.db.keys).length === keys);
        ok("outside a DM nothing is a key exchange", await a.hear([f("type", "DH KEY")], { channel: OLD }) === null);
        a.close();
    }

    // --- KEY REQUEST ---------------------------------------------------------------------------
    for (const [what, t, hidden, o, trusted, asks] of [
        ["a friend's", 1, 0, {}, false, false],
        ["a friend's, of a hidden key", 1, 1, {}, false, true],
        ["a friend's, of a hidden key, trusted", 1, 1, {}, true, false],
        ["a stranger's", 1, 0, { stranger: true }, false, true],
        ["a stranger's, trusted", 1, 0, { stranger: true }, true, false],
        ["of a DM key", 2, 1, {}, false, true],
    ] as const) for (const no of [false, true]) {
        const a = await person({ ...o, no }), d = await a.dmKey(trusted), bytes = key32(), hash = await a.add(bytes, t, "shared", hidden);
        for (const id of [OLD, NEW, "gone"]) a.set(id, { k: hash });
        a.set(DM, { w: 1 });
        await a.hear([f("type", "KEY REQUEST"), b("requestedKey", util.Base64ToBytes(hash))]);
        await wait(30);
        const T = `KEY REQUEST, ${what}${no ? ", no" : ""}: `, text = a.sent[0], denied = asks && no;
        ok(T + "asked about if it has to be", a.asked.length === (asks ? 1 : 0), a.asked);
        ok(T + "answered accordingly", a.sent.length === 1 && property("status", text) === (denied ? "DENIED" : "OK"), a.sent.length);
        if (!denied) {
            ok(T + "the key itself", util.BytesToBase64(bytesIn("key", text)) === d.hash && same(await crypt.aes.decrypt(d.key, bytesIn("sharedKey", text)), bytes));
            ok(T + "hidden if it is", property("keyHidden", text) === (t === 1 && hidden ? "YES" : null));
            ok(T + "with its channels, not DMs", property("sharedChannels", text) === (t === 1 ? JSON.stringify([OLD, NEW]) : null), property("sharedChannels", text));
        }
        ok(T + "no longer waiting once it is sent", denied ? a.dm.w === 1 : a.dm.w === undefined, a.dm);
        a.close();
    }
    {
        const a = await person();
        await a.hear([f("type", "KEY REQUEST"), b("requestedKey", new Uint8Array(16))]); await wait(20);
        ok("a key that is not there: NOT FOUND", property("status", a.sent[0] ?? "") === "NOT FOUND");
        await a.dmKey();
        await shareKey(a.ctx, a.store.db.personalKeyHash, DM);
        ok("one's own personal key goes by one's name", property("keyType", a.sent[1]) === "PERSONAL" && property("keyDescriptor", a.sent[1]) === "<@1>'s personal key");
        a.set(DM, { k: "AAAAAAAAAAAAAAAAAAAAAA==" });
        ok("without the channel's key nothing is shared", await shareKey(a.ctx, a.store.db.personalKeyHash, DM).then(() => false, () => true) && a.sent.length === 2);
        a.close();
    }

    // --- a key that is missing -----------------------------------------------------------------
    const MISSING = "S0VZS0VZS0VZS0VZS0VZSw==";
    {
        const a = await person();
        let done = false;
        const getting = obtainKey(a.ctx, MISSING, them, "m").then(() => { done = true; });
        await wait(15);
        ok("a missing key: an exchange first", a.log.join() === "send DH KEY" && !done, a.log);
        await obtainKey(a.ctx, MISSING, them, "m");
        ok("...once", a.sent.length === 1);
        a.store.apply((s) => ({ ...s, db: { ...s.db, channels: { ...s.db.channels, [DM]: { ...s.db.channels[DM], w: undefined } } } }));
        a.ctx.bus.fire("exchanged", THEM); await wait(15);
        ok("...then it is asked for", a.log.at(-1) === "send KEY REQUEST" && !done && a.dm.w === 1 && a.let, a.log);
        ok("...by its hash", util.BytesToBase64(bytesIn("requestedKey", a.sent[1])) === MISSING);
        a.ctx.bus.fire("keyShared", MISSING); await getting;
        ok("...until it comes", done && Object.keys(a.store.session.ongoing).length === 0, a.store.session.ongoing);
        a.close();
    }
    {
        const a = await person();
        a.set(DM, { s: 5 });
        void obtainKey(a.ctx, MISSING, them, "m").catch(() => {}); await wait(15);
        ok("after an exchange it is asked for at once", a.log.join() === "send KEY REQUEST", a.log);
        a.close();
    }
    {
        const a = await person({ stranger: true, no: true });
        a.set(DM, { s: 5 });
        await obtainKey(a.ctx, MISSING, them, "m");
        ok("a stranger is not asked for it without a yes", a.asked.length === 1 && a.sent.length === 0, a.asked);
        a.close();
        const c = await person({ stranger: true, no: true });
        await c.dmKey(true); c.set(DM, { s: 5 });
        void obtainKey(c.ctx, MISSING, them, "m").catch(() => {}); await wait(15);
        ok("...unless their key is trusted", c.asked.length === 0 && c.log.join() === "send KEY REQUEST", c.log);
        c.close();
    }
});
