/** What leaves Discord: what is encrypted, what is refused, and what is told about files. */
import { Store } from "../src/state";
import { Bus, type Context } from "../src/context";
import { create } from "../src/db";
import { configure } from "../src/channels";
import { key as keyOf, saveKey } from "../src/keys";
import { hookSend } from "../src/send";
import { Gate } from "../src/gate";
import { decode, parse } from "../src/message";
import crypt from "../src/crypt";
import { util } from "../src/util";
import { checks, ok } from "./lib/check";
import { usePage, wait } from "./lib/page";
import { patcher } from "./lib/world";

const CHANNEL = "555", OPEN = "556";
const SEND = 0, EDIT = 1;

/** The plugin in front of a Discord that notes all it is told to do. `locked`: no password yet. */
const person = async (o: { locked?: boolean } = {}) => {
    const sent: any[] = [], events: any[] = [], toasts: string[] = [], messages: any[] = [], uploaded: any[] = [];
    const state = await create("");
    const store = new Store(state, () => {}, false);
    const prototype: any = {
        upload() { uploaded.push({ ...this }); return "up"; },
        uploadFileToCloud() { return this.item.file; },
        buildOriginalMd5Headers() { return this._originalMd5 ? { md5: this._originalMd5 } : {}; },
    };
    const discord: any = {
        queue: { enqueue: (packet: any) => { sent.push(packet); return "queued"; } },
        dispatcher: { dispatch: (event: any) => { events.push(event); } },
        users: { getUser: (id: string) => ({ id, username: "u" + id }), getCurrentUser: () => ({ id: "1", username: "me" }) },
        channels: { getChannel: (id: string) => ({ id, type: 0, guild_id: "9", name: id }) },
        guilds: { getGuild: () => ({ id: "9", name: "G" }) },
        messages: { getMessage: (channel_id: string, id: string) => ({ id, channel_id }) },
        actions: { _sendMessage: async (...args: any[]) => { messages.push(args); return "sent"; } },
        http: { post: async () => "posted" },
        cloudUpload: { prototype },
        cloudHelper: { getUploadPayload: (u: any) => ({ id: "7", filename: u.filename, file_size: 1, is_clip: true, title: "t" }) },
        uploader: { prototype: { uploadFiles: async (files: any) => files } },
    };
    const ctx: Context = {
        store, discord, signal: new AbortController().signal, bus: new Bus(), own: new WeakSet(), waiting: new Map(),
        followUps: new Map(), encrypted: new Set(), log: () => {}, toast: () => {}, ask: async () => false,
    };
    store.apply(configure(discord, CHANNEL, { e: 1 }));
    const gate = new Gate(discord, o.locked ? store.db : null, () => {}, (text) => { toasts.push(text); });
    hookSend(gate, patcher());
    if (!o.locked) gate.open(ctx);
    return {
        ctx, store, discord, gate, sent, events, toasts, messages, uploaded,
        say: (content: any, over: object = {}, type = SEND) =>
            discord.queue.enqueue({ type, message: { channelId: CHANNEL, content, nonce: "n", ...over } }, () => {}),
        edit: (content: string, messageId: string, channelId = OPEN) =>
            discord.queue.enqueue({ type: EDIT, message: { channelId, content, messageId } }, () => {}),
        post: (content: string, options?: any) => discord.actions._sendMessage(CHANNEL, { content }, options),
        file: (name = "p.png", over: object = {}) => Object.assign(Object.create(prototype), {
            id: "f", channelId: CHANNEL, filename: name, mimeType: "image/png", _originalMd5: "md5", allowOptimization: true,
            currentSize: 3, preCompressionSize: 3, item: { file: new File(["abc"], name), platform: 1 }, ...over,
        }),
        read: async (packet: any) => {
            const parsed = parse(packet.message);
            return parsed?.kind === "encrypted" ? decode((await keyOf(store.state, parsed.hash))!, parsed.body) : null;
        },
    };
};

usePage();
checks(async () => {
    // --- texts --------------------------------------------------------------------
    {
        const a = await person();
        await a.say("hello");
        ok("a text is encrypted", await a.read(a.sent[0]) === "hello" && a.sent[0].message.nonce === "n", a.sent[0]);
        await a.say("<:ENC:1>⁣ typed");
        ok("...mark and all, if that was typed", await a.read(a.sent[1]) === "<:ENC:1>⁣ typed");
        await a.say("open", { channelId: OPEN });
        ok("not where the lock is open", a.sent[2].message.content === "open");
        await a.say("", {}, 5);
        ok("what is no text is refused", a.sent.length === 3 && a.toasts.length === 1, a.toasts);
        await a.say(undefined); await a.say(7);
        ok("...and so is a message without one", a.sent.length === 3 && a.toasts.length === 3, a.toasts);
        await a.say(Array.from(crypt.aes.getRandomBytes(4000), (n) => String.fromCharCode(33 + n % 90)).join(""));
        ok("one that gets too long is refused", a.sent.length === 3 && a.toasts.at(-1)!.includes("too long"), a.toasts);
        const failed = a.events.filter((e) => e.type === "MESSAGE_SEND_FAILED");
        ok("a refused message is drawn as failed", failed.length === 3 && failed.every((e) => e.messageId === "n" && e.channelId === CHANNEL), failed);
        const own = { type: SEND, message: { channelId: CHANNEL, content: "mine" } };
        a.ctx.own.add(own); a.discord.queue.enqueue(own, () => {});
        ok("the plugin's own go as they are", a.sent.at(-1) === own);
    }
    {
        const a = await person();
        a.store.apply((s) => ({ ...s, db: { ...s.db, channels: {} } }));
        await a.edit("<:ENC:1>⁣ new", "1", CHANNEL);
        ok("a channel gets its settings with its first encrypted message", a.store.db.channels[CHANNEL]?.k === a.store.db.personalKeyHash && a.store.db.channels[CHANNEL].e === 0, a.store.db.channels);
        a.store.apply(configure(a.discord, CHANNEL, { e: 1, k: "AAAAAAAAAAAAAAAAAAAAAA==" }));
        await a.say("x");
        ok("without its key nothing is sent", a.sent.length === 1 && a.toasts.length === 1);
    }

    // --- edits ------------------------------------------------------------------------
    {
        const a = await person();
        a.ctx.encrypted.add("1");
        await a.edit("again", "1");
        ok("an encrypted message stays encrypted", await a.read(a.sent[0]) === "again" && a.sent[0].type === EDIT);
        await a.edit("<:ENC:465534298662109185>⁣ again", "2");
        ok("...known by its mark too, which is not sent", await a.read(a.sent[1]) === "again");
        await a.edit(":ENC_key: again", "2");
        ok("...as the edit box has it", await a.read(a.sent[2]) === "again");
        await a.edit("plain", "3");
        ok("a plain one stays plain", a.sent[3].message.content === "plain");
        a.store.apply(configure(a.discord, OPEN, { k: "AAAAAAAAAAAAAAAAAAAAAA==" }));
        await a.edit("again", "1");
        ok("one that cannot be encrypted is refused, and not drawn as failed", a.sent.length === 4 && a.toasts.length === 1 && a.events.length === 0, a.events);
    }
    {
        const a = await person({ locked: true });
        a.gate.held.add("1");
        await a.edit("x", "1"); await a.edit("<:ENC:1>⁣ x", "2");
        ok("locked, no encrypted message is edited", a.sent.length === 0 && a.toasts.length === 2);
        await a.edit("x", "3"); ok("...but others are", a.sent.length === 1);
    }

    // --- what is sent with a text ----------------------------------------------------------
    {
        const a = await person(), other = await a.store.run((s) => s.then(saveKey(crypt.aes.getRandomBytes(32), 1, "other")));
        const mine = a.file("a.png"), wrong = a.file("b.png"), plain = a.file("c.png");
        await mine.upload(); await wrong.upload(); wrong.ENCRYPTED_HASH = other;
        ok("encrypted files go with it", await a.post("x", { attachmentsToUpload: [mine] }) === "sent" && a.messages.length === 1);
        for (const [what, options] of [
            ["a scheduled message", { scheduledTimestamp: 1 }], ["a poll", { poll: {} }], ["a voice message", { flags: 1 << 13 }],
            ["a file that is not encrypted", { attachmentsToUpload: [mine, plain] }], ["a file under another key", { attachmentsToUpload: [mine, wrong] }],
        ] as [string, any][]) {
            const n = a.toasts.length;
            ok(what + " is refused", await a.post("x", options) === undefined && a.messages.length === 1 && a.toasts.length === n + 1, a.toasts);
        }
        await wait(5);
        a.events.length = 0;
        await a.post("text", { attachmentsToUpload: [mine, wrong, plain], messageReference: { channel_id: CHANNEL, message_id: "5" }, allowedMentions: { replied_user: false } }); await wait(5);
        const [draft, files, reply] = ["DRAFT_SAVE", "UPLOAD_ATTACHMENT_SET_UPLOADS", "CREATE_PENDING_REPLY"].map((type) => a.events.find((e) => e.type === type));
        ok("the text is put back", draft?.draft === "text" && draft.channelId === CHANNEL);
        ok("...the files that may be sent", files?.uploads.length === 1 && files.uploads[0] === mine, files);
        ok("...and the reply, with or without a ping", reply?.message.id === "5" && reply.shouldMention === false, reply);
        a.events.length = 0;
        await a.post("", { poll: {}, messageReference: { channel_id: CHANNEL, message_id: "5" } }); await wait(5);
        ok("nothing is put back that was not there", a.events.length === 1 && a.events[0].shouldMention === true, a.events);
        ok("where the lock is open all of it is sent", await a.discord.actions._sendMessage(OPEN, { content: "x" }, { poll: {}, attachmentsToUpload: [plain] }) === "sent");
    }
    {
        const a = await person({ locked: true });
        ok("locked, nothing is sent", await a.post("x", { poll: {} }) === undefined && await a.post("x") === undefined && a.messages.length === 0);
        await wait(5);
        ok("...and the text is put back", a.events.filter((e) => e.type === "DRAFT_SAVE").length === 2, a.events);
    }

    // --- files -------------------------------------------------------------------------------
    {
        const a = await person(), f = a.file("me.png"), item = f.item, plain = item.file;
        ok("a file is encrypted and uploaded", await f.upload() === "up" && f.ENCRYPTED_FILE instanceof File && f.ENCRYPTED_HASH === a.store.db.personalKeyHash);
        const key = (await keyOf(a.store.state, f.ENCRYPTED_HASH))!, up = a.uploaded[0];
        ok("...to be read again", new TextDecoder().decode(await crypt.aes.decrypt(key, await f.ENCRYPTED_FILE.arrayBuffer())) === "abc"
            && await crypt.aes.decryptString(key, util.Base64urlToBytes(f.ENCRYPTED_FILE.name)) === "me.png");
        ok("when the upload starts Discord knows no kind of it", up.mimeType === "application/octet-stream" && up.allowOptimization === false, up);
        ok("...no fingerprint", up._originalMd5 === null, up);
        ok("...and no size", up.currentSize === f.ENCRYPTED_FILE.size && up.preCompressionSize === f.ENCRYPTED_FILE.size);
        f._originalMd5 = "later";
        ok("nor a fingerprint made later", Object.keys(f.buildOriginalMd5Headers()).length === 0);
        const payload = a.discord.cloudHelper.getUploadPayload(f);
        ok("its name, size and nothing else are told", JSON.stringify(payload) === JSON.stringify({ id: "7", is_clip: false, filename: f.ENCRYPTED_FILE.name, file_size: f.ENCRYPTED_FILE.size }), payload);
        ok("what goes up is encrypted", f.uploadFileToCloud() === f.ENCRYPTED_FILE);
        ok("...and the plain file is only lent away", f.item === item && f.item.file === plain);
        Object.assign(f, { description: "d", clip: {}, durationSecs: 1, waveform: "w", spoiler: true });
        await a.discord.uploader.prototype.uploadFiles([f]);
        ok("when it is sent nothing of the plain one is left", f.item.file === f.ENCRYPTED_FILE && f.item.platform === 1 && f.filename === f.ENCRYPTED_FILE.name
            && !f.spoiler && [f.description, f.clip, f.mimeType, f.durationSecs, f.waveform].every((x) => x === undefined), f);
        const raw = a.file("raw.png");
        ok("a plain one is not sent", await a.discord.uploader.prototype.uploadFiles([f, raw]).then(() => false, () => true));
        const open = a.file("open.png", { channelId: OPEN });
        ok("where the lock is open files are left alone", await open.upload() === "up" && !open.ENCRYPTED_FILE && open.mimeType === "image/png"
            && open.buildOriginalMd5Headers().md5 === "md5" && open.uploadFileToCloud() === open.item.file && a.discord.cloudHelper.getUploadPayload(open).title === "t"
            && (await a.discord.uploader.prototype.uploadFiles([open]))[0].filename === "open.png");
    }
    for (const locked of [false, true]) {
        const a = await person({ locked }), f = a.file();
        a.store.apply((s) => ({ ...s, db: { ...s.db, channels: { [CHANNEL]: { ...s.db.channels[CHANNEL], k: "AAAAAAAAAAAAAAAAAAAAAA==" } } } }));
        await f.upload();
        const e = a.events[0];
        ok(`a file that cannot be encrypted${locked ? ", locked" : ""} is not uploaded`, a.uploaded.length === 0 && a.toasts.length === 1);
        ok("...and taken out of the message", e?.type === "UPLOAD_ATTACHMENT_REMOVE_FILE" && e.id === "f" && e.channelId === CHANNEL, a.events);
    }

    // --- forum posts ----------------------------------------------------------------------------
    for (const locked of [false, true]) {
        const a = await person({ locked }), post = (id: string, body: any) => a.discord.http.post({ url: `/channels/${id}/threads?x=1`, body });
        const T = locked ? ", locked" : "";
        ok("a forum post is refused" + T, await post(CHANNEL, { message: {} }).then(() => false, () => true) && a.toasts.length === 1);
        ok("...a thread without a text is not" + T, await post(CHANNEL, {}) === "posted");
        ok("...nor one where the lock is open" + T, await post(OPEN, { message: {} }) === "posted");
    }
});
