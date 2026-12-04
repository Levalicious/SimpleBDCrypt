/**
 * What is measured, in the browser. run.mjs builds this once for every version
 * of src/ and opens it once for every sample.
 */
import { Store, type State } from "../src/state";
import { Bus, type Context } from "../src/context";
import { changePassword, create, open } from "../src/db";
import { key as keyOf, saveKey } from "../src/keys";
import { hookReceive } from "../src/receive";
import { hookSend } from "../src/send";
import { Gate } from "../src/gate";
import { encode } from "../src/message";
import { encryptName } from "../src/files";
import crypt from "../src/crypt";

declare global { interface Window { [name: string]: any } }
const g: any = globalThis;

const CHANNEL = "555", OTHER = "556";
const params = new URLSearchParams(location.search);
const version = params.get("version")!, sizes = JSON.parse(params.get("sizes")!);
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const check = (good: unknown, what: string): void => { if (!good) throw new Error("wrong result: " + what); };

/** What reaches Discord goes here. */
let onEvent: (event: any) => void = () => {};
let onPacket: (packet: any) => void = () => {};

/** One version of the plugin, or none. */
interface Side {
    dispatch(event: any): unknown;
    enqueue(packet: any): unknown;
    changePassword(password: string): Promise<unknown>;
}

const user = (id: string) => ({ id, username: "u" + id, discriminator: "0" });
const channel = (id: string) => ({ id, type: 0, guild_id: "9", name: "general" });
const guild = { id: "9", name: "G", roles: {} };
const queue = () => ({ enqueue: (packet: any) => onPacket(packet), handleSend() {}, handleEdit() {} });
const dispatcher = () => ({ dispatch: (event: any) => onEvent(event), wait() {} });

const none = async (): Promise<Side> => {
    const q = queue(), d = dispatcher();
    return { dispatch: (e) => d.dispatch(e), enqueue: (p) => q.enqueue(p), changePassword: async () => {} };
};

/** BetterDiscord's patcher does more; what it adds is the same for every version. */
const patch = (target: any, name: string, over: (self: any, args: any[], original: any) => any) => {
    const original = target[name];
    target[name] = function (...args: any[]) { return over(this, args, original); };
};

const ours = async (state: State): Promise<Side> => {
    const discord: any = {
        queue: queue(), dispatcher: dispatcher(),
        users: { getUser: user, getCurrentUser: () => user("11") },
        channels: { getChannel: channel, getDMFromUserId: () => undefined },
        guilds: { getGuild: () => guild }, selected: { getChannelId: () => CHANNEL },
        members: { getMember: () => ({ roles: [] }) }, roles: { getRolesSnapshot: () => ({}) },
        relationships: { isFriend: () => true }, permissions: { can: () => true }, can: () => true,
        privateChannels: { ensurePrivateChannel: async () => "900" }, messages: { getMessage() {} },
        cloudUpload: { prototype: { upload() {}, uploadFileToCloud() {} } }, cloudHelper: { getUploadPayload: () => ({}) },
        uploader: { prototype: { uploadFiles: async () => {} } }, actions: { _sendMessage: async () => {} }, http: { post: async () => {} },
    };
    const store = new Store({ ...state, session: { ...state.session, channelId: CHANNEL, guildId: "9" } }, (db) => { JSON.stringify(db); }, false);
    const ctx: Context = {
        store, discord, signal: new AbortController().signal, bus: new Bus(), own: new WeakSet(), waiting: new Map(),
        followUps: new Map(), encrypted: new Set(), log: (...x) => console.log(...x), toast: () => {}, ask: async () => false,
    };
    const gate = new Gate(discord, null, ctx.log, ctx.toast);
    const api = { Patcher: { instead: patch, after: (t: any, n: string, f: any) => patch(t, n, (s, a, o) => { const r = o.apply(s, a); return f(s, a, r) ?? r; }) } };
    hookSend(gate, api as any);
    hookReceive(gate, api as any);
    gate.open(ctx);
    return {
        dispatch: (e) => discord.dispatcher.dispatch(e),
        enqueue: (p) => discord.queue.enqueue(p, () => {}),
        changePassword: (password) => store.run((start) => start.then(changePassword(password))),
    };
};

const old = async (state: State, password: string): Promise<Side> => {
    const q = queue(), d = dispatcher(), raw = d.dispatch;
    let saved = JSON.stringify(state.db);
    class GuildStore { static displayName = "GuildStore"; getGuild() { return guild; } }
    class Upload { upload() {} uploadFileToCloud() {} }
    g.__can = () => true;
    const permissions = {};
    Object.entries({
        a: 0n, b: 1720707884502593n, c: 8798106288300n,
        d: (0, eval)("(function can(e) { let {permission: t, user: n, context: r} = e; return window.__can(t); })"),
    }).forEach(([name, value]) => Object.defineProperty(permissions, name, { get: () => value, enumerable: true }));
    const modules = [
        q, d, permissions, Upload, new GuildStore(),
        { getUser: user, getUsers() {}, getCurrentUser: () => user("11") },
        { getChannel: channel, getDMFromUserId: () => undefined },
        { getChannelId: () => CHANNEL, getVoiceChannelId() {}, getLastSelectedChannelId() {} },
        { upload() {}, cancel() {}, instantBatchUpload() {}, uploadFiles() {} }, { getUploadPayload: () => ({}) },
        { isFriend: () => true, isBlocked() {}, getFriendIDs() {} },
        { openPrivateChannel() {}, ensurePrivateChannel: async () => "900", closePrivateChannel() {} },
        { getMessage() {}, getMessages() {} },
    ];
    const c = Object.fromEntries(modules.map((exports, i) => [i, { exports }]));
    Object.assign(g, {
        unsafeWindow: window, webpackChunkdiscord_app: { push: ([, , run]: any) => run({ c }) },
        GM_getValue: () => saved, GM_setValue: (_: string, value: string) => { saved = value; },
        GM_xmlhttpRequest: (o: any) => setTimeout(() => o.onload({ response: new TextEncoder().encode("430057166368407584 x\n").buffer }), 1),
    });
    const source = (await (await fetch("/sdc.js")).text()).replace("  return InitPromise;\n})();", `
  window.__sdc = { get utils() { return Utils; }, get db() { return DataBase; } };
  return InitPromise;
})();`);
    (0, eval)(source);
    const until = async (f: () => unknown, what: string) => { for (let i = 0; !f(); i++) { if (i > 1000) throw new Error("the old plugin: " + what); await wait(5); } };
    const submit = (selector: string, text: string) => {
        const form = document.querySelector(selector)!;
        (form.querySelector(".SDC_PASSWORD") as HTMLInputElement).value = text;
        form.dispatchEvent(new Event("submit", { cancelable: true }));
    };
    await until(() => g.__sdc, "did not start");
    if (password !== "") {
        await until(() => document.querySelector(".SDC_UNBLOCK"), "did not ask for the password");
        submit(".SDC_UNBLOCK", password);
    }
    await until(() => d.dispatch !== raw, "did not hook Discord");
    await wait(400);
    return {
        dispatch: (e) => d.dispatch(e),
        enqueue: (p) => (q as any).enqueue(p, () => {}),
        changePassword: (next) => new Promise<void>((done) => {
            g.__sdc.utils.NewDbPassword(done);
            submit(".SDC_CHANGEPASSWORD", next);
        }),
    };
};

const side = (state: State, password = ""): Promise<Side> =>
    version === "none" ? none() : version === "old" ? old(state, password) : ours(state);

// --- what they are given ----------------------------------------------------------

const PLAIN = "a message like any other, with a link to https://example.com/page and a name, <@22>";
const WORDS = "the quick brown fox jumps over the lazy dog while nobody is looking at all".split(" ");
const textOf = (n: number, length: number): string => {
    let text = "", x = n + 1;
    while (text.length < length) { x = (x * 1103515245 + 12345) % 2147483648; text += WORDS[x % WORDS.length] + " "; }
    return text.slice(0, length);
};
const message = (n: number, content: string, over: object = {}) => ({
    id: String(1000 + n), channel_id: CHANNEL, author: user("22"), timestamp: new Date(Date.now() - 100000 + n).toISOString(),
    content, embeds: [], attachments: [], mentions: [], ...over,
});

/** A database with a channel and its key. */
const prepare = async (password = "", keys = 0) => {
    const store = new Store(await create(password), () => {}, false);
    const hash = await store.run((s) => s.then(saveKey(crypt.aes.getRandomBytes(32), 1, "group")));
    for (let i = 1; i < keys; i++) await store.run((s) => s.then(saveKey(crypt.aes.getRandomBytes(32), 1, "key " + i)));
    store.apply((s) => ({ ...s, db: { ...s.db, channels: { [CHANNEL]: { k: hash, e: 1, l: Date.now(), d: `<#${CHANNEL}>` } } } }));
    return { state: store.state, hash, key: (await keyOf(store.state, hash))! };
};

/** The time until Discord has the event. */
const timed = async (s: Side, event: any): Promise<{ ms: number; got: any }> => {
    let got: any = null, arrived!: () => void, ms = 0;
    const arrival = new Promise<void>((done) => { arrived = done; });
    const began = performance.now();
    onEvent = (e) => { if (got) return; ms = performance.now() - began; got = e; arrived(); };
    s.dispatch(event);
    await arrival;
    return { ms, got };
};

// --- the benchmarks ------------------------------------------------------------------

/** Opening a channel: 50 encrypted messages of one length. */
const opening = async () => {
    const { state, hash, key } = await prepare();
    const messages: any[] = [];
    for (let i = 0; i < 50; i++) messages.push(message(i, await encode(key, hash, textOf(i, sizes.length))));
    check(messages.every((m) => m.content.length <= 2000), "too long for Discord");
    const s = await side(state), warm: number[] = [];
    let first = 0;
    for (let i = 0; i < sizes.warmup + sizes.times; i++) {
        const { ms, got } = await timed(s, { type: "LOAD_MESSAGES_SUCCESS", channelId: CHANNEL, messages: structuredClone(messages) });
        check(got.messages.length === 50 && got.messages.every((m: any, n: number) => m.content.endsWith(">" + textOf(n, sizes.length))), "texts");
        if (i === 0) first = ms;
        if (i >= sizes.warmup) warm.push(ms);
        await wait(2);
    }
    return { first: [first], warm };
};

/** What is not encrypted: one message, 50 in a list, one being sent. In microseconds. */
const plain = async () => {
    const { state } = await prepare();
    const s = await side(state);
    const result: Record<string, number[]> = { received: [], list: [], sent: [] };
    const EACH = sizes.each;
    const kinds: Record<string, (n: number) => Promise<void> | void> = {
        received: (n) => arrive((done) => { onEvent = done; s.dispatch({ type: "MESSAGE_CREATE", message: message(n, PLAIN) }); }),
        list: (n) => arrive((done) => { onEvent = done; s.dispatch({ type: "LOAD_MESSAGES_SUCCESS", channelId: CHANNEL, messages: lists[n] }); }),
        sent: (n) => arrive((done) => { onPacket = done; s.enqueue({ type: 0, message: { channelId: OTHER, content: PLAIN, nonce: String(n) } }); }),
    };
    /** Goes on at once if what is waited for has come already. */
    const arrive = (f: (done: () => void) => void): Promise<void> | void => {
        let came = false, resolve: (() => void) | null = null;
        f(() => { came = true; resolve?.(); });
        if (!came) return new Promise<void>((done) => { resolve = done; });
    };
    let lists: any[] = [];
    for (let round = 0; round < sizes.warmup + sizes.times; round++)
        for (const [name, run] of Object.entries(kinds)) {
            lists = name === "list" ? Array.from({ length: EACH }, () => Array.from({ length: 50 }, (_, i) => message(i, PLAIN))) : [];
            const began = performance.now();
            for (let n = 0; n < EACH; n++) { const p = run(n); if (p) await p; }
            const us = (performance.now() - began) * 1000 / EACH;
            if (round >= sizes.warmup) result[name].push(us);
            await wait(1);
        }
    return result;
};

/** Changing the password, which encrypts every key again. */
const password = async () => {
    const { state } = await prepare("one", sizes.keys);
    check(Object.keys(state.db.keys).length >= sizes.keys, "keys");
    const opened = (await open(state.db, "one"))!;
    const s = await side(opened, "one"), all: number[] = [];
    for (let i = 0; i < sizes.warmup + sizes.times; i++) {
        const began = performance.now();
        await s.changePassword("password " + i);
        if (i >= sizes.warmup) all.push(performance.now() - began);
        await wait(20);
    }
    if (version === "old") check(await open(g.__sdc.db, "password " + (sizes.warmup + sizes.times - 1)), "password");
    return { change: all };
};

/** Transfers that share a line evenly. */
class Line {
    private active = new Map<object, { left: number; done: () => void }>();
    private last = 0;
    private timer: any = null;
    constructor(private bytesPerMs: number) {}

    carry(bytes: number): Promise<void> {
        return new Promise((done) => { this.pass(); this.active.set({}, { left: bytes, done }); this.plan(); });
    }
    private pass(): void {
        const now = performance.now(), share = (now - this.last) * this.bytesPerMs / Math.max(1, this.active.size);
        this.last = now;
        for (const t of this.active.values()) t.left -= share;
    }
    private plan(): void {
        clearTimeout(this.timer);
        for (const [id, t] of [...this.active]) if (t.left <= 1) { this.active.delete(id); t.done(); }
        if (!this.active.size) return;
        const least = Math.min(...[...this.active.values()].map((t) => t.left));
        this.timer = setTimeout(() => { this.pass(); this.plan(); }, least * this.active.size / this.bytesPerMs);
    }
}

/** Pictures of two messages, over a line that is made up. */
const pictures = async () => {
    const { state, hash, key } = await prepare();
    const files: ArrayBuffer[] = [];
    for (let i = 0; i < 20; i++) {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 320;
        const ctx = canvas.getContext("2d")!, image = ctx.createImageData(320, 320);
        for (let at = 0; at < image.data.length; at += 65536) crypto.getRandomValues(image.data.subarray(at, at + 65536));
        for (let at = 3; at < image.data.length; at += 4) image.data[at] = 255;
        ctx.putImageData(image, 0, 0);
        const png = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), "image/png"));
        files.push((await crypt.aes.encrypt(key, await png.arrayBuffer())).buffer as ArrayBuffer);
    }
    const line = new Line(sizes.megabits * 1e6 / 8 / 1000);
    g.BdApi = { Net: { fetch: async (url: string) => {
        await wait(sizes.latency);
        const file = files[Number(/(\d+)$/.exec(url)![1])];
        await line.carry(file.byteLength);
        return { ok: true, arrayBuffer: async () => file.slice(0) };
    } } };
    const s = await side(state), messages: any[] = [];
    for (let m = 0; m < 2; m++) {
        const attachments: any[] = [];
        for (let i = 0; i < 10; i++) attachments.push({ filename: await encryptName(key, `p${i}.png`), url: `https://cdn.discordapp.com/${m * 10 + i}` });
        messages.push(message(m, await encode(key, hash, "pictures"), { attachments }));
    }
    const times: number[] = [];
    let last!: () => void;
    const over = new Promise<void>((done) => { last = done; });
    const began = performance.now();
    onEvent = (e) => { if (e.type === "MESSAGE_UPDATE" && times.push(performance.now() - began) === 20) last(); };
    s.dispatch({ type: "LOAD_MESSAGES_SUCCESS", channelId: CHANNEL, messages });
    await over;
    return { first: [times[0]], all: [times[19]] };
};

const benchmarks: Record<string, () => Promise<Record<string, number[]>>> = { opening, plain, password, pictures };
benchmarks[params.get("bench")!]().then(
    (result) => ({ result }), (err) => ({ error: err instanceof Error ? err.stack : String(err) }))
    .then((body) => fetch("/done", { method: "POST", body: JSON.stringify(body) }));
