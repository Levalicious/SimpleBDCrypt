/** The finished plugin file, loaded the way BetterDiscord loads it. */
import { checks, ok } from "./lib/check";
import { JSDOM, wait } from "./lib/page";
import { patcher } from "./lib/world";
declare const require: any, process: any;
const fs = require("fs"), path = require("path");

const root = path.join(process.env.TESTS, "..");
const FILE: string = process.env.PLUGIN ?? path.join(root, "SimpleBDCrypt.plugin.js");
const text: string = fs.readFileSync(FILE, "utf8");
const pack = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

checks(async () => {
    const head = /^\/\*\*[\s\S]*?\*\//.exec(text)?.[0] ?? "";
    const meta = Object.fromEntries([...head.matchAll(/@(\w+)\s+(.+)/g)].map(([, name, value]) => [name, value.trim()]));
    for (const name of ["name", "author", "description", "version"]) ok("the file says its " + name, meta[name], head);
    ok("its version is the package's", meta.version === pack.version, [meta.version, pack.version]);
    ok("it is not minified and has no source map", text.split("\n").length > 500 && !text.includes("sourceMappingURL"));
    ok("it needs no other file", !/\brequire\(/.test(text));

    const { window } = new JSDOM('<body><div id="app-mount"><main><section aria-label="x"><div><h1>chat</h1></div></section><ul data-list-id="chat-messages"></ul></main></div></body>',
        { url: "https://discord.com/" });
    for (const name of ["document", "Element", "HTMLElement", "HTMLInputElement", "HTMLCanvasElement", "MutationObserver"])
        (globalThis as any)[name] = window[name];
    (globalThis as any).window = window;
    // the page's listeners want the page's signals
    window.EventTarget.prototype.addEventListener = new Proxy(window.EventTarget.prototype.addEventListener, {
        apply: (f, self, [type, listener, options]) => {
            const { signal, ...rest } = typeof options === "object" && options ? options : { capture: !!options } as any;
            signal?.addEventListener("abort", () => self.removeEventListener(type, listener, rest));
            return Reflect.apply(f, self, [type, listener, rest]);
        },
    });

    const sent: any[] = [], shown: any[] = [], toasts: string[] = [], styles = new Set<string>(), saved: Record<string, any> = {};
    const original = { enqueue: (p: any, done: any) => { sent.push(p); done({ ok: true }); }, dispatch: (e: any) => { shown.push(e); } };
    const queue: any = { ...original }, dispatcher: any = { ...original };
    const stores: Record<string, any> = {
        UserStore: { getUser: (id: string) => ({ id, username: id }), getCurrentUser: () => ({ id: "1", username: "me" }) },
        ChannelStore: { getChannel: (id: string) => ({ id, type: 1, recipients: ["2"] }), getDMFromUserId: () => "9" },
        GuildStore: { getGuild() {} }, SelectedChannelStore: { getChannelId: () => "9" }, RelationshipStore: { isFriend: () => true },
        PermissionStore: { can: () => true }, MessageStore: { getMessage() {} }, GuildMemberStore: {}, GuildRoleStore: {},
    };
    class Upload { upload() {} uploadFileToCloud() {} uploadFiles() {} }
    const found: Record<string, any> = {
        enqueue: queue, actionLogger: dispatcher, openPrivateChannel: { ensurePrivateChannel: async () => "9" },
        getUploadPayload: { getUploadPayload() {} }, get: { post: async () => {} }, sendMessage: { _sendMessage: async () => {} },
    };
    let undo: (() => void)[] = [];
    class BdApi {
        static Webpack = {
            getStore: (name: string) => stores[name], getByKeys: (first: string) => found[first],
            getByPrototypeKeys: () => Upload, getModule: () => undefined,
        };
        static Net = { fetch: async () => new Response("") };
        Logger = { log() {} };
        UI = { showToast: (t: string) => { toasts.push(t); } };
        DOM = { addStyle: (css: string) => { styles.add(css); }, removeStyle: () => { styles.clear(); } };
        Data = { load: (key: string) => saved[key], save: (key: string, value: any) => { saved[key] = JSON.parse(JSON.stringify(value)); } };
        Patcher = {
            ...patcher().Patcher,
            instead: (target: any, name: string, f: any) => {
                const was = target[name];
                undo.push(() => { target[name] = was; });
                patcher().Patcher.instead(target, name, f);
            },
            unpatchAll: () => { undo.reverse().forEach((f) => f()); undo = []; },
        };
    }
    (globalThis as any).BdApi = BdApi;

    const Plugin = require(FILE);
    ok("the file gives a class", typeof Plugin === "function" && typeof Plugin.prototype.start === "function" && typeof Plugin.prototype.stop === "function");
    const plugin = new Plugin(meta);
    ok("loading it does nothing yet", sent.length === 0 && styles.size === 0 && queue.enqueue === original.enqueue);

    plugin.start();
    await wait(50);
    const doc = window.document;
    ok("with no database it asks, and makes none by itself", doc.querySelector(".SDC_CREATEDB") && saved.db === undefined);
    doc.querySelector(".SDC_PASSWORD").value = "a long password";
    doc.querySelector(".SDC_CREATEDB").dispatchEvent(new window.Event("submit", { cancelable: true }));
    await wait(400);
    ok("a new database is saved, and locked", saved.db?.isEncrypted && saved.db.keys[saved.db.personalKeyHash], Object.keys(saved));
    ok("the lock button appears", doc.querySelector(".SDC_TOGGLE"));
    ok("nothing went wrong", toasts.length === 0, toasts);

    const say = (content: string) => queue.enqueue({ type: 0, message: { channelId: "9", content, nonce: "n" } }, () => {});
    await say("plain");
    ok("with the lock off a text is sent as it is", sent.at(-1).message.content === "plain");
    doc.querySelector(".SDC_TOGGLE").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await wait(20);
    await say("secret");
    const out: string = sent.at(-1).message.content;
    ok("with the lock on it is encrypted", /^[⠀-⣿]{16,} `/.test(out) && !out.includes("secret"), out);
    await dispatcher.dispatch({ type: "MESSAGE_CREATE", message: { id: "5", channel_id: "9", content: out, author: { id: "1", username: "me" }, timestamp: new Date().toISOString(), embeds: [], attachments: [] } });
    ok("and read again", shown.at(-1).message.content.endsWith(">secret"), shown.at(-1));
    ok("what was in the page's hands is unchanged by it", out === sent.at(-1).message.content);

    plugin.stop();
    await wait(20);
    ok("stopping puts Discord's functions back", queue.enqueue === original.enqueue && dispatcher.dispatch === original.dispatch);
    ok("...and leaves nothing on the page", !doc.querySelector(".sdc, .SDC_TOGGLE, .SDC_MENU") && styles.size === 0, doc.body.innerHTML.slice(0, 300));
    ok("...nor its commands", window.SdcSetPingOn === undefined);
    ok("...and the lock is remembered", saved.db.channels["9"]?.e === 1);

    // again, with the database locked
    plugin.start();
    await wait(50);
    ok("a locked database asks for its password", doc.querySelector(".SDC_UNBLOCK"));
    const count = sent.length;
    await say("too early");
    ok("until then nothing leaves an encrypted chat", sent.length === count && toasts.length === 1, toasts);
    const unlock = async (password: string) => {
        doc.querySelector(".SDC_PASSWORD").value = password;
        doc.querySelector(".SDC_UNBLOCK").dispatchEvent(new window.Event("submit", { cancelable: true }));
        await wait(100);
    };
    await unlock("wrong");
    ok("a wrong password asks again", doc.querySelector(".SDC_UNBLOCK"));
    await unlock("a long password");
    ok("the right one opens it", !doc.querySelector(".SDC_UNBLOCK") && doc.querySelector(".SDC_TOGGLE"));
    await say("now");
    ok("...and sending works, encrypted", sent.length === count + 1 && /^[⠀-⣿]/.test(sent.at(-1).message.content));
    plugin.stop();
});
