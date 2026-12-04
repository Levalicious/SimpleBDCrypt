/** What becomes of the events Discord gets: what is shown, when, and what is asked. */
import { Store } from "../src/state";
import { Bus, type Context } from "../src/context";
import { create } from "../src/db";
import { configure } from "../src/channels";
import { key as keyOf, saveKey } from "../src/keys";
import { hookReceive } from "../src/receive";
import { forgetAsked } from "../src/receive/keychange";
import { Gate } from "../src/gate";
import { encode, system } from "../src/message";
import { encryptName } from "../src/files";
import crypt from "../src/crypt";
import { util } from "../src/util";
import { checks, ok } from "./lib/check";
import { usePage, wait } from "./lib/page";
import { patcher } from "./lib/world";

const CHANNEL = "555", DM = "900";
const ENC = "<:ENC:465534298662109185>";
const key32 = () => crypt.aes.getRandomBytes(32);
const g: any = globalThis;

/** The plugin, and all that reaches Discord. `second` does not ask for keys. */
const person = async (o: { second?: boolean; stranger?: boolean } = {}) => {
    const reached: any[] = [], topics: string[] = [];
    let during: ((event: any) => void) | null = null;
    const state = await create("");
    const store = new Store({ ...state, db: { ...state.db, ...(o.second && { isSecondary: true }) } }, () => {}, false);
    const bus = new Bus(), fire = bus.fire.bind(bus);
    bus.fire = (topic, key) => { topics.push(`${topic} ${key}`); fire(topic, key); };
    const discord: any = {
        queue: { enqueue: (_: any, done: any) => setTimeout(() => done({ ok: true }), 1) },
        dispatcher: { dispatch: (event: any) => { reached.push(event); during?.(event); } },
        users: { getUser: (id: string) => ({ id, username: "u" + id }), getCurrentUser: () => ({ id: "1", username: "me" }) },
        channels: { getChannel: (id: string) => id === DM ? { id, type: 1, recipients: ["2"] } : { id, type: 0, guild_id: "9", name: "c" }, getDMFromUserId: () => DM },
        guilds: { getGuild: () => ({ id: "9", name: "G", roles: {} }) }, relationships: { isFriend: () => !o.stranger },
        privateChannels: { ensurePrivateChannel: async () => DM },
    };
    const stop = new AbortController();
    const ctx: any = {
        store, discord, bus, signal: stop.signal, own: new WeakSet(), waiting: new Map(), followUps: new Map(), encrypted: new Set(),
        log: () => {}, toast: () => {}, ask: async () => false,
    } satisfies Context;
    const gate = new Gate(discord, null, () => {}, () => {});
    hookReceive(gate, patcher());
    gate.open(ctx);
    let n = 100, time = Date.now() - 100000;
    return {
        ctx, store, reached, topics, stop,
        dispatch: (event: any) => discord.dispatcher.dispatch(event),
        during: (f: ((event: any) => void) | null) => { during = f; },
        add: (t: 1 | 2 | 3 = 1, d = "k", bytes = key32()) => store.run((s) => s.then(saveKey(bytes, t, d))),
        set: (over: object, id = CHANNEL) => store.apply(configure(discord, id, over)),
        raw: async (hash: string, text: string) => encode((await keyOf(store.state, hash))!, hash, text),
        message: (content: string, over: object = {}) => ({
            id: String(n++), channel_id: CHANNEL, author: { id: "2", username: "two" }, timestamp: new Date(time += 1000).toISOString(),
            content, embeds: [], attachments: [], ...over,
        }),
        /** What Discord has of a message, the latest of it. */
        shown: (id: string) => reached.flatMap((e) => [...e.message ? [e.message] : [], ...e.messages ?? []]).filter((m) => m.id === id).at(-1),
        updates: (id: string) => reached.filter((e) => e.type === "MESSAGE_UPDATE" && e.message.id === id).length,
        close: () => { stop.abort(new Error("over")); store.close(); forgetAsked(); },
    };
};
type Person = Awaited<ReturnType<typeof person>>;

/** A key that is not there, and a text under it. */
const missing = async (text: string) => {
    const bytes = key32(), hash = util.BytesToBase64(await crypt.hash.sha512_128(bytes));
    return { bytes, hash, content: await encode(await crypt.aes.importKey(bytes), hash, text) };
};
const come = async (a: Person, m: { bytes: Uint8Array<ArrayBuffer>; hash: string }) => { await a.add(1, "came", m.bytes); a.ctx.bus.fire("keyShared", m.hash); };
const create_ = (message: any) => ({ type: "MESSAGE_CREATE", message });

usePage();
g.BdApi = { Net: { fetch: () => Promise.reject(new Error("no network")) } };
checks(async () => {
    // --- what is shown ------------------------------------------------------------
    {
        const a = await person(), k = await a.add();
        a.store.apply((s) => ({ ...s, db: { ...s.db, keys: { ...s.db.keys, [k]: { ...s.db.keys[k], l: 1 } } } }));
        const m = a.message(await a.raw(k, "hello")), before = Date.now();
        a.set({ k }); a.dispatch(create_(m)); await wait(20);
        ok("a text is shown, marked", a.shown(m.id).content === ENC + "hello", a.shown(m.id));
        ok("...its key was seen", a.store.db.keys[k].l >= before && a.ctx.encrypted.has(m.id));
        a.store.apply((s) => ({ ...s, db: { ...s.db, keys: { ...s.db.keys, [k]: { ...s.db.keys[k], l: 1 } } } }));
        const bad = a.message(util.PayloadEncode(util.ConcatBuffers(util.Base64ToBytes(k), new Uint8Array(40))) + m.content.slice(m.content.indexOf(" `")));
        a.dispatch(create_(bad)); await wait(20);
        ok("one that cannot be read says so", a.shown(bad.id).content.includes("UNKNOWN FORMAT"));
        ok("...and its key was seen too", a.store.db.keys[k].l >= before);
        const plain = a.message("plain"); a.dispatch(create_(plain));
        ok("anything else goes on at once, as it is", a.reached.at(-1).message === plain);
        const list = [a.message(await a.raw(k, "1")), a.message("2"), a.message(await a.raw(k, "3"))];
        a.dispatch({ type: "LOAD_MESSAGES_SUCCESS", messages: list }); await wait(20);
        ok("a list stays in order", a.reached.at(-1).messages.map((x: any) => x.content).join() === [ENC + "1", "2", ENC + "3"].join());
        a.dispatch({ type: "MESSAGE_UPDATE", message: { id: "x", channel_id: CHANNEL, embeds: [{ footer: { text: "SimpleDiscordCrypt" } }] } }); await wait(5);
        ok("an embed filled in later does not show the encrypted one", !a.reached.some((e) => e.message?.id === "x"));
        a.store.apply((s) => ({ ...s, db: { ...s.db, pingOn: "[" } }));
        const m2 = a.message(await a.raw(k, "still")); a.dispatch(create_(m2)); await wait(20);
        ok("what fails is shown as it came", a.shown(m2.id) === m2, a.shown(m2.id));
        a.close();
    }
    {
        const a = await person({ second: true }), k = await a.add(), key = (await keyOf(a.store.state, k))!;
        a.set({ k });
        const attachments = [{ filename: await encryptName(key, "p.png"), url: "https://cdn.discordapp.com/p" }];
        const reply = a.message(await a.raw(k, "first"), { attachments });
        const m = a.message(await a.raw(k, "second"), { referenced_message: reply });
        a.dispatch(create_(m)); await wait(20);
        const r = a.shown(m.id).referenced_message;
        ok("the message replied to is shown too", r.content === ENC + "first" && a.shown(m.id).content === ENC + "second", r);
        ok("...without opening its files", r.attachments === attachments && r.embeds.length === 0, r);
        const x = await missing("later"), late = a.message(x.content), m2 = a.message("plain", { referenced_message: late });
        a.dispatch(create_(m2)); await wait(20);
        ok("one without its key waits for it", a.ctx.waiting.get(x.hash)?.length === 1 && a.ctx.followUps.size === 0, a.ctx.waiting.size);
        a.close();
    }

    // --- edits ----------------------------------------------------------------------
    {
        const a = await person({ second: true }), k = await a.add(), other = await a.add(1, "other");
        a.set({ k });
        // Discord may hand on the same object with another text
        const m: any = a.message(await a.raw(k, "before"));
        a.dispatch(create_(m)); await wait(20);
        m.content = await a.raw(k, "after");
        a.dispatch({ type: "MESSAGE_UPDATE", message: m }); await wait(20);
        ok("an edited message shows its new text", a.shown(m.id).content === ENC + "after", a.shown(m.id));
        m.content = await a.raw(other, "elsewhere");
        a.dispatch({ type: "MESSAGE_UPDATE", message: m }); await wait(20);
        ok("...also under another key", a.shown(m.id).content.endsWith("elsewhere") && a.shown(m.id).content.startsWith("<:ENC_other:"), a.shown(m.id));
        m.content = "plain now";
        a.dispatch({ type: "MESSAGE_UPDATE", message: m }); await wait(20);
        ok("...or not encrypted any more", a.shown(m.id).content === "plain now");
        m.content = await a.raw(k, "encrypted again");
        a.dispatch({ type: "LOAD_MESSAGES_SUCCESS", messages: [m] }); await wait(20);
        ok("...and loaded again later", a.shown(m.id).content === ENC + "encrypted again");
        const reply: any = a.message(await a.raw(k, "one")), r = a.message(await a.raw(k, "re"), { referenced_message: reply });
        a.dispatch(create_(r)); await wait(20);
        reply.content = await a.raw(k, "two");
        a.dispatch({ type: "LOAD_MESSAGES_SUCCESS", messages: [r] }); await wait(20);
        ok("...and so is one replied to", a.shown(r.id).referenced_message.content === ENC + "two", a.shown(r.id));
        const said = a.message(system("*type*: `DH KEY`"), { channel_id: DM, referenced_message: reply });
        a.dispatch(create_(said)); await wait(20);
        ok("...also by a key-exchange message", a.shown(said.id).referenced_message.content === ENC + "two" && a.shown(said.id).content.startsWith("💻"), a.shown(said.id));
        const x = await missing("first"), y = await missing("second"), late: any = a.message(x.content);
        a.dispatch(create_(late)); await wait(20);
        a.dispatch({ type: "MESSAGE_UPDATE", message: { ...late, content: y.content } }); await wait(20);
        ok("edited while its key is missing it waits for the other", a.ctx.waiting.get(y.hash)?.length === 1 && a.shown(late.id).content.includes("UNKNOWN KEY"));
        a.close();
    }

    // --- pictures -------------------------------------------------------------------
    {
        const a = await person({ second: true }), k = await a.add(), key = (await keyOf(a.store.state, k))!;
        a.set({ k }); a.store.apply((s) => ({ ...s, session: { ...s.session, channelId: CHANNEL } }));
        const noNetwork = g.BdApi.Net.fetch, order: string[] = [];
        const picture = await crypt.aes.encrypt(key, new Uint8Array([1, 2, 3]));
        g.BdApi.Net.fetch = async () => { order.push("load"); return new Response(picture); };
        g.Image = class {
            private done: any = {}; naturalWidth = 9; naturalHeight = 8; width = 9; height = 8;
            addEventListener(name: string, f: any) { this.done[name] = f; }
            set src(_: string) { setTimeout(() => this.done.load(), 1); }
        };
        a.during((e) => { if (e.type === "MESSAGE_CREATE") order.push("shown"); });
        const file = async (name: string) => ({ filename: await encryptName(key, name), url: "https://cdn.discordapp.com/" + name });
        const m = a.message(await a.raw(k, "see https://i.imgur.com/a.png"), { attachments: [await file("p.png"), await file("t.txt"), await file("SPOILER_s.png")] });
        a.dispatch(create_(m)); await wait(150);
        const first = a.reached.find((e) => e.type === "MESSAGE_CREATE").message, last = a.shown(m.id);
        ok("a message is shown before its pictures are loaded", order[0] === "shown" && order.includes("load"), order);
        ok("...with a place for each, and its other files", first.embeds.length === 2 && first.attachments.length === 1 && first.attachments[0].filename === "t.txt", first);
        ok("...then a linked picture has its size", last.embeds[0].thumbnail.width === 9 && last.embeds[0].url.includes("imgur"), last.embeds);
        ok("...an attached one is there", last.embeds[1].url.startsWith("blob:") && last.embeds[1].thumbnail.height === 8, last.embeds);
        ok("...a hidden one is added to the files", last.attachments.length === 2 && last.attachments[0].filename === "t.txt" && last.attachments[1].filename === "SPOILER_s.png", last.attachments);
        ok("...and its text stays", last.content === first.content && a.updates(m.id) === 3, a.updates(m.id));
        const none = a.message(await a.raw(k, "nothing to load")); a.dispatch(create_(none)); await wait(20);
        ok("one without any is shown once", a.updates(none.id) === 0 && a.shown(none.id).attachments.length === 0);
        const reply = a.message(await a.raw(k, "https://i.imgur.com/b.png"), { attachments: [await file("q.png")] });
        const m2 = a.message(await a.raw(k, "re"), { referenced_message: reply }); a.dispatch(create_(m2)); await wait(60);
        ok("of one replied to only links are loaded", a.updates(reply.id) === 1 && !("thumbnail" in a.shown(reply.id)) && a.shown(reply.id).embeds.length === 1 && a.shown(reply.id).attachments === reply.attachments, a.shown(reply.id));
        g.BdApi.Net.fetch = noNetwork;
        a.close();
    }

    // --- keys that are missing -------------------------------------------------------
    {
        const a = await person(), x = await missing("soon"), m = a.message(x.content);
        a.dispatch(create_(m)); await wait(300);
        ok("a missing key is given some time", a.reached.length === 0);
        await come(a, x); await wait(30);
        ok("...and the text is shown when it comes", a.shown(m.id)?.content.endsWith("soon") && a.updates(m.id) === 0, a.reached);
        a.close();
    }
    for (const [what, wrap, left] of [
        ["a message", (m: any) => create_(m), 0],
        ["one of a list", (m: any) => ({ type: "LOAD_MESSAGES_SUCCESS", messages: [{ ...m, id: "p", content: "p" }, m] }), 1],
        ["a pin", (m: any) => ({ type: "LOAD_PINNED_MESSAGES_SUCCESS", pins: [{ message: m }, { message: { ...m, id: "p", content: "p" } }] }), 1],
        ["one found", (m: any) => ({ type: "SEARCH_MESSAGES_SUCCESS", data: [{ messages: [[m, { ...m, id: "p", content: "p" }]] }] }), 2],
    ] as const) {
        const a = await person(), x = await missing("gone"), m = a.message(x.content);
        a.dispatch(wrap(m)); await wait(30);
        a.dispatch({ type: "MESSAGE_DELETE", id: m.id }); await wait(30);
        const e = a.reached.find((r) => r.type !== "MESSAGE_DELETE"), got = e ? [...e.message ? [e.message] : [], ...e.messages ?? [], ...(e.pins ?? []).map((p: any) => p.message), ...(e.data ?? []).flatMap((d: any) => d.messages.flat())] : [];
        ok(`${what}, deleted while its key is waited for`, got.length === left && got.every(Boolean) && (left === 2 ? got[0] === m : !got.some((q: any) => q.id === m.id)), got);
        ok("...leaves nothing behind", a.ctx.followUps.size === 0, a.ctx.followUps.size);
        a.close();
    }
    {
        const a = await person({ second: true }), x = await missing("at last"), m = a.message(x.content);
        a.dispatch(create_(m)); await wait(20);
        ok("without its key a message says so", a.shown(m.id).content.includes("UNKNOWN KEY"));
        a.dispatch({ type: "LOAD_MESSAGES_SUCCESS", messages: [m] }); await wait(20);
        ok("...and waits once, however often it is loaded", a.ctx.waiting.get(x.hash)?.length === 1);
        a.close();
    }
    {
        const a = await person({ second: true }), x = await missing("meanwhile"), m = a.message(x.content);
        a.during((e) => { if (e.type === "MESSAGE_CREATE") { a.during(null); a.store.apply((s) => s); const k = util.BytesToBase64(x.bytes);
            a.store.apply((s) => ({ ...s, db: { ...s.db, keys: { ...s.db.keys, [x.hash]: { t: 1, d: "k", r: 1, l: 1, h: 0, k } } } })); } });
        a.dispatch(create_(m)); await wait(40);
        ok("a key that comes while it is being shown is used", a.shown(m.id).content.endsWith("meanwhile") && a.updates(m.id) === 1, a.shown(m.id));
        a.close();
    }
    {
        // the key comes in a message of its own
        const a = await person(), dm = key32(), dmHash = await a.add(2, "DM", dm), x = await missing("told"), k = await crypt.aes.importKey(x.bytes);
        a.set({ k: dmHash }, DM); a.set({ s: 1 }, DM);
        a.store.apply((s) => ({ ...s, db: { ...s.db, isSecondary: true }, session: { ...s.session, whitelist: { "2": true } } }));
        const m = a.message(x.content, { attachments: [{ filename: await encryptName(k, "p.png"), url: "https://cdn.discordapp.com/p" }] });
        a.dispatch(create_(m)); await wait(20);
        const b = (name: string, bytes: any) => `*${name}*: \`${util.PayloadEncode(bytes)}\``;
        a.dispatch(create_(a.message(system(["*type*: `KEY SHARE`", "*status*: `OK`", b("key", util.Base64ToBytes(dmHash)),
            b("sharedKey", await crypt.aes.encrypt(await crypt.aes.importKey(dm), x.bytes)), "*keyType*: `GROUP`", "*keyDescriptor*: `g`"].join("\n")), { channel_id: DM }))); await wait(60);
        ok("a key that is shared shows what waited for it", a.shown(m.id).content.endsWith("told") && a.ctx.waiting.size === 0, a.shown(m.id));
        ok("...and what follows on that", a.ctx.followUps.size === 0, a.ctx.followUps.size);
        a.close();
    }
    {
        const a = await person({ stranger: true });
        let answer!: (yes: boolean) => void;
        a.ctx.ask = () => new Promise((done) => { answer = done; });
        const m = a.message(system("*type*: `DH KEY`\n*dhKey*: `⠁`"), { channel_id: DM });
        a.dispatch(create_(m)); await wait(20);
        ok("a stranger's key exchange is shown as blocked", a.shown(m.id).content.includes("BLOCKED"));
        a.stop.abort(new Error("over")); answer(true); await wait(30);
        ok("...and once the plugin has stopped, stays so", a.updates(m.id) === 0);
        a.close();
    }

    // --- the key of a channel --------------------------------------------------------------
    /** `n` messages under a key, all at once, `ago` ms before now plus their order. */
    const flood = async (a: Person, hash: string, n: number, ago = 50000) => {
        const base = Date.now() - ago, messages: any[] = [];
        for (let i = 0; i < n; i++) messages.push(a.message(await a.raw(hash, "t"), { timestamp: new Date(base + i).toISOString() }));
        a.dispatch({ type: "LOAD_MESSAGES_SUCCESS", messages }); await wait(30);
        return messages;
    };
    const asking = async (own: 1 | 2 = 1) => {
        const a = await person(), mine = await a.add(own, "mine"), other = await a.add(1, "other"), asks: any[] = [];
        a.ctx.ask = (text: string, _: boolean, signal: AbortSignal) => new Promise((done) => {
            asks.push({ text, signal, answer: done });
            signal.addEventListener("abort", () => done(false));
        });
        a.set({ k: mine });
        return { a, mine, other, asks };
    };
    {
        const { a, mine, other, asks } = await asking();
        await flood(a, other, 9); ok("nine under another key: nothing yet", asks.length === 0);
        await flood(a, other, 1, 40000); ok("ten: whether to use it", asks.length === 1 && asks[0].text.includes('"other"'), asks);
        await flood(a, other, 5, 30000); ok("...asked once", asks.length === 1);
        asks[0].answer(true); await wait(10);
        ok("...yes changes it", a.store.db.channels[CHANNEL].k === other && mine !== other);
        a.close();
    }
    {
        const { a, mine, other, asks } = await asking();
        await flood(a, other, 10); asks[0].answer(false); await wait(10);
        await flood(a, other, 10, 40000);
        ok("no leaves it, and is not asked again", a.store.db.channels[CHANNEL].k === mine && asks.length === 1, asks.length);
        a.close();
    }
    {
        const { a, other, asks } = await asking(), last = (await flood(a, other, 10)).at(-1);
        // the first of them to be counted is the one asked for
        for (const m of a.reached.at(-1).messages) if (asks.length === 1 && !asks[0].signal.aborted) a.dispatch({ type: "MESSAGE_DELETE", id: m.id });
        await wait(10); void last;
        ok("its message deleted: the question goes away", asks[0].signal.aborted);
        await flood(a, other, 9, 40000); ok("...counting starts over", asks.length === 1);
        await flood(a, other, 1, 30000); ok("...and it may be asked again", asks.length === 2, asks.length);
        a.close();
    }
    {
        const { a, other, asks } = await asking();
        await flood(a, other, 12, 8 * 86400000); ok("old messages do not count", asks.length === 0);
        a.close();
    }
    {
        const { a, mine, other, asks } = await asking();
        await flood(a, mine, 1, 10000); await flood(a, other, 12, 50000); ok("nor any before the last under its own key", asks.length === 0);
        a.close();
    }
    {
        const { a, mine, other, asks } = await asking();
        await flood(a, other, 9, 60000); await flood(a, mine, 1, 50000); await flood(a, other, 9, 40000); ok("one under its own key starts over", asks.length === 0);
        a.close();
    }
    {
        const { a, other, asks } = await asking(2);
        await flood(a, other, 12); ok("a key that was agreed on is kept", asks.length === 0);
        a.close();
    }
    {
        const { a, mine, other, asks } = await asking();
        a.store.apply((s) => ({ ...s, db: { ...s.db, keyRotators: { [mine]: { interval: 1e9, start: Date.now() + 1e9, seed: mine } } } }));
        await flood(a, other, 12); ok("so is one that rotates", asks.length === 0);
        a.close();
    }

    // --- where one is ---------------------------------------------------------------------------
    {
        const a = await person();
        a.set({ l: 1 });
        a.dispatch({ type: "CHANNEL_SELECT", channelId: CHANNEL, guildId: "9" });
        ok("a channel that is opened is noted", a.store.session.channelId === CHANNEL && a.store.session.guildId === "9" && a.store.db.channels[CHANNEL].l > 1);
        ok("...and told", a.topics.join() === "selected " + CHANNEL, a.topics);
        a.dispatch({ type: "MESSAGE_DELETE_BULK", ids: ["7", "8"] });
        ok("so are deleted messages", a.topics.slice(1).join() === "deleted 7,deleted 8", a.topics);
        ok("all of it goes on to Discord", a.reached.length === 2);
        a.close();
    }
});
