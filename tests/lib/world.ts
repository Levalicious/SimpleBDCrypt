/** Two people in a DM, each with the old plugin or the new one. */
import { Store, type State } from "../../src/state";
import { Bus, type Context } from "../../src/context";
import { create } from "../../src/db";
import { configure } from "../../src/channels";
import { hookReceive } from "../../src/receive";
import { hookSend } from "../../src/send";
import { startExchange, shareKey } from "../../src/exchange";
import { Gate } from "../../src/gate";
import { FakeImageData, JSDOM, bitmapOf, fakeCanvas, wait } from "./page";
declare const require: any, process: any;

export const DM = "900";
/** What both people's Discord says. A test may change it. */
export const setting = {
    friends: true,
    guild: { id: "9", name: "G", roles: {} } as any,
    channel: { id: "555", type: 0, guild_id: "9", name: "gen" } as any,
    memberRoles: [] as string[],
    /** Discord's own answer to whether someone may do something */
    can: (_permission: bigint): boolean => true,
};

export const user = (id: string) => ({ id, username: "u" + id, discriminator: "0" });
const channelOf = (other: string) => (id: string) =>
    id === DM ? { id: DM, type: 1, recipients: [other], name: "dm" }
        : id === setting.channel.id ? setting.channel : undefined;

export interface Wire { send(from: string, packet: any, done: (result: any) => void): void }
export interface Person {
    kind: "old" | "new"; me: string; seen: Map<string, any>; asks: string[]; readonly db: any;
    dispatch(event: any): any; say(text: string, channelId?: string): any; start(): any; share(hash: string): any;
    lock(on: number): void; setYes(yes: boolean): void; close(): void;
    /** the old plugin's insides */
    old?: any;
    /** the new plugin's */
    ctx?: Context;
}

// The old plugin, unchanged but for a way to look inside.
const SOURCE: string = require("fs").readFileSync(process.env.TESTS + "/sdc/SimpleDiscordCrypt.user.js", "utf8")
    .replace("  return InitPromise;\n})();", `
  window.__sdc = { get db() { return DataBase; }, get utils() { return Utils; }, get cache() { return Cache; } };
  return InitPromise;
})();`);

export const joinOld = async (me: string, other: string, wire: Wire, db: any, password?: string): Promise<Person> => {
    const { window } = new JSDOM('<!doctype html><body><div id="app-mount"></div></body>',
        { url: "https://discord.com/channels/@me/" + DM, runScripts: "outside-only", pretendToBeVisual: true });
    const seen = new Map<string, any>(), asks: string[] = [];
    let saved = JSON.stringify(db), yes = true;
    const createElement = window.document.createElement.bind(window.document);
    window.document.createElement = (tag: string) => tag === "canvas" ? fakeCanvas() : createElement(tag);
    Object.defineProperty(window, "crypto", { value: globalThis.crypto });
    Object.assign(window, {
        TextEncoder, TextDecoder, Blob, File, createImageBitmap: bitmapOf, ImageData: FakeImageData, unsafeWindow: window,
        GM_getValue: () => saved, GM_setValue: (_: string, value: string) => { saved = value; },
        GM_xmlhttpRequest: (o: any) => setTimeout(() => o.onload({ response: new TextEncoder().encode("430057166368407584 x\n").buffer }), 1),
        FileReader: class {
            onload: any; result: any;
            readAsArrayBuffer(blob: Blob) { blob.arrayBuffer().then((r) => { this.result = r; this.onload(); }); }
        },
    });
    window.console.log = window.console.error = () => {};
    class GuildStore { static displayName = "GuildStore"; getGuild() { return setting.guild; } }
    class Upload { upload() {} uploadFileToCloud() {} }
    window.__can = (permission: bigint) => setting.can(permission);
    const permissions = {};
    Object.entries({
        a: 0n, b: 1720707884502593n, c: 8798106288300n,
        d: window.eval("(function can(e) { let {permission: t, user: n, context: r} = e; return window.__can(t); })"),
    }).forEach(([name, value]) => Object.defineProperty(permissions, name, { get: () => value, enumerable: true }));
    const queue: any = { enqueue: (packet: any, done: any) => wire.send(me, packet, done), handleSend() {}, handleEdit() {} };
    const dispatcher: any = {
        dispatch: (e: any) => { if (e.message) seen.set(e.message.id, { ...e.message }); }, wait() {},
    };
    const modules = [
        queue, dispatcher, permissions, Upload, new GuildStore(),
        { getUser: user, getUsers() {}, getCurrentUser: () => user(me) },
        { getChannel: channelOf(other), getDMFromUserId: (id: string) => id === other ? DM : undefined },
        { getChannelId: () => DM, getVoiceChannelId() {}, getLastSelectedChannelId() {} },
        { upload() {}, cancel() {}, instantBatchUpload() {}, uploadFiles() {} }, { getUploadPayload: () => ({}) },
        { isFriend: () => setting.friends, isBlocked() {}, getFriendIDs() {} },
        { openPrivateChannel() {}, ensurePrivateChannel: async () => DM, closePrivateChannel() {} },
        { getMessage() {}, getMessages() {} },
    ];
    const c = Object.fromEntries(modules.map((exports, i) => [i, { exports }]));
    window.webpackChunkdiscord_app = { push: ([, , run]: any) => run({ c }) };
    const answering = setInterval(() => {
        for (const popup of window.document.querySelectorAll(".sdc-window[style*=fixed]")) {
            asks.push(popup.textContent.trim().split("\n")[0]);
            popup.querySelector(yes ? ".SDC_OK" : ".SDC_CANCEL").click();
        }
    }, 5);
    window.eval(SOURCE);
    await wait(30);
    if (password !== undefined) {
        const form = window.document.querySelector(".SDC_UNBLOCK");
        form.querySelector(".SDC_PASSWORD").value = password;
        form.dispatchEvent(new window.Event("submit", { cancelable: true }));
        await wait(60);
    }
    const old = window.__sdc;
    return {
        kind: "old", me, seen, asks, old, get db() { return old.db; },
        dispatch: (e) => dispatcher.dispatch(e),
        say: (content, channelId = DM) => queue.enqueue({ type: 0, message: { channelId, content } }, () => {}),
        start: () => old.utils.InitKeyExchange({ id: other }),
        share: (hash) => old.utils.ShareKey(hash, DM),
        lock: (on) => { old.utils.GetOrCreateChannelConfig(DM).e = on; },
        setYes: (value) => { yes = value; },
        close: () => { clearInterval(answering); window.close(); },
    };
};

/** A patcher as BetterDiscord's. */
export const patcher = () => {
    const wrap = (target: any, name: string, over: (self: any, args: any[], original: any) => any) => {
        const original = target[name];
        target[name] = function (...args: any[]) { return over(this, args, original); };
    };
    return { Patcher: {
        instead: wrap,
        after: (target: any, name: string, f: any) => wrap(target, name, (self, args, original) => {
            const result = original.apply(self, args);
            return f(self, args, result) ?? result;
        }),
    } };
};

export const joinNew = async (me: string, other: string, wire: Wire, state: State): Promise<Person> => {
    const seen = new Map<string, any>(), asks: string[] = [];
    let yes = true;
    const discord: any = {
        queue: { enqueue: (packet: any, done: any) => wire.send(me, packet, done) },
        dispatcher: { dispatch: (e: any) => { if (e.message) seen.set(e.message.id, { ...seen.get(e.message.id), ...e.message }); } },
        users: { getUser: user, getCurrentUser: () => user(me) },
        channels: { getChannel: channelOf(other), getDMFromUserId: (id: string) => id === other ? DM : undefined },
        guilds: { getGuild: () => setting.guild }, selected: { getChannelId: () => DM },
        members: { getMember: () => ({ roles: setting.memberRoles }) }, roles: { getRolesSnapshot: () => setting.guild.roles },
        relationships: { isFriend: () => setting.friends }, permissions: { can: () => true },
        can: ({ permission }: any) => setting.can(permission),
        privateChannels: { ensurePrivateChannel: async () => DM }, messages: { getMessage() {} },
        cloudUpload: { prototype: { upload() {}, uploadFileToCloud() {} } }, cloudHelper: { getUploadPayload: () => ({}) },
        uploader: { prototype: { uploadFiles: async () => {} } }, actions: { _sendMessage: async () => {} }, http: { post: async () => {} },
    };
    const stop = new AbortController();
    const store = new Store({ ...state, session: { ...state.session, channelId: DM } }, () => {}, false);
    const ctx: Context = {
        store, discord, signal: stop.signal, bus: new Bus(), own: new WeakSet(), waiting: new Map(), followUps: new Map(),
        encrypted: new Set(), log: () => {}, toast: () => {}, ask: async (text) => { asks.push(text); return yes; },
    };
    const gate = new Gate(discord, null, ctx.log, ctx.toast), api = patcher();
    hookSend(gate, api);
    hookReceive(gate, api);
    gate.open(ctx);
    return {
        kind: "new", me, seen, asks, ctx, get db() { return store.db; },
        dispatch: (e) => discord.dispatcher.dispatch(e),
        say: (content, channelId = DM) => discord.queue.enqueue({ type: 0, message: { channelId, content, nonce: "1" } }, () => {}),
        start: () => startExchange(ctx, user(other)),
        share: (hash) => shareKey(ctx, hash, DM),
        lock: (on) => store.apply(configure(discord, DM, { e: on })),
        setYes: (value) => { yes = value; },
        close: () => { stop.abort(new Error("over")); store.close(); },
    };
};

/** What is between them: it numbers messages and hands each to both. */
export const world = () => {
    const people: Person[] = [], sent: any[] = [];
    let id = 1000, clock = Date.now() - 500000;
    const wire: Wire = { send(from, packet, done) {
        if (packet.type !== 0) return;
        clock += 1000;
        const content = String(packet.message.content);
        if (content.length > 2000) { done({ ok: false }); return; }
        const message = {
            id: String(id++), channel_id: packet.message.channelId, content, author: user(from),
            timestamp: new Date(clock).toISOString(), embeds: [], attachments: [],
        };
        sent.push(message);
        done({ ok: true });
        for (const person of people)
            setTimeout(() => person.dispatch({ type: "MESSAGE_CREATE", channelId: DM, message: structuredClone(message) }), 1);
    } };
    return { wire, sent, people };
};

/** Two people who have never met. */
export const pair = async (first: string, second: string) => {
    const w = world();
    const make = async (kind: string, me: string, other: string): Promise<Person> => {
        const state = await create("");
        const person = kind === "old" ? await joinOld(me, other, w.wire, structuredClone(state.db)) : await joinNew(me, other, w.wire, state);
        w.people.push(person);
        return person;
    };
    return { w, a: await make(first, "11", "22"), b: await make(second, "22", "11") };
};
