import type { Context } from "./context";
import type { Gate } from "./gate";
import { EDIT, SEND, type Packet, type Upload } from "./discord";
import { configure, encrypts, newConfig } from "./channels";
import { key as keyOf } from "./keys";
import { encode } from "./message";
import { encryptUpload } from "./files";

const MAX_LENGTH = 2000;
const VOICE_MESSAGE = 1 << 13;
const DRAFT = 0;
/** The mark a decrypted message is shown with, as it is or as the edit box has it. */
const markRegex = /^(?:<:ENC(?:_\w*)?:\d{1,20}>|:ENC(?:_\w*)?:)\u2063?\s*/;
const threadsRegex = /\/channels\/(\d+)\/threads\b/;

/** What is to happen to a text before it is sent. */
export type Plan =
    | { readonly kind: "as it is" }
    | { readonly kind: "encrypt"; readonly text: string; readonly hash: string; readonly isNew: boolean };

/**
 * The channel's lock decides, and nothing that is typed. `edited` is the message
 * being edited, if one is: an encrypted one stays encrypted whatever the lock.
 */
export const plan = (ctx: Context, channelId: string, content: string, edited?: string): Plan => {
    const { db } = ctx.store;
    const config = db.channels[channelId];
    const marked = edited !== undefined && markRegex.test(content);
    const was = edited !== undefined && (marked || ctx.encrypted.has(edited));
    if (!was && !encrypts(ctx.store.state, ctx.discord, channelId)) return { kind: "as it is" };
    return {
        kind: "encrypt", text: marked ? content.replace(markRegex, "") : content, isNew: !config,
        hash: (config ?? newConfig(ctx.discord, db, channelId)).k,
    };
};

const tooLong = (text: string): string => {
    if (text.length > MAX_LENGTH) throw new Error("too long once it is encrypted");
    return text;
};

const encryptPacket = (ctx: Context, packet: Packet, channelId: string, p: Extract<Plan, { kind: "encrypt" }>): Promise<Packet> => {
    if (packet.type !== SEND && packet.type !== EDIT)
        return Promise.reject(new Error("this kind of message cannot be encrypted"));
    return keyOf(ctx.store.state, p.hash)
        .then((key) => key ?? Promise.reject(new Error("its key is missing")))
        .then((key) => encode(key, p.hash, p.text))
        .then(tooLong)
        .then((content) => {
            if (p.isNew) ctx.store.apply(configure(ctx.discord, channelId, {}));
            return { ...packet, message: { ...packet.message!, content } };
        });
};

/** Says why something was not sent, and leaves it at that. */
const refuse = (gate: Gate, err: unknown): void => {
    gate.log("not sent", err);
    gate.toast("Not sent: " + (err instanceof Error ? err.message : String(err)));
};
const LOCKED = new Error("unlock the database first");

// Discord draws a message before it is sent. Told that it failed, it says so.
const drawnAsFailed = (gate: Gate, packet: Packet): void => {
    const { channelId, nonce } = packet.message ?? {};
    if (packet.type === SEND && channelId && nonce)
        gate.discord.dispatcher.dispatch({ type: "MESSAGE_SEND_FAILED", channelId, messageId: nonce });
};

/** Puts back what the message box was emptied of: text, files and reply. */
const putBack = (gate: Gate, channelId: string, text: string, options: any, uploads: Upload[]): void => {
    const { dispatcher, messages, channels } = gate.discord;
    // after Discord is done emptying it
    setTimeout(() => {
        if (text) dispatcher.dispatch({ type: "DRAFT_SAVE", channelId, draft: text, draftType: DRAFT });
        if (uploads.length) dispatcher.dispatch({ type: "UPLOAD_ATTACHMENT_SET_UPLOADS", channelId, uploads, draftType: DRAFT });
        const to = options?.messageReference;
        const message = to && messages.getMessage(to.channel_id, to.message_id);
        const channel = to && channels.getChannel(to.channel_id);
        if (message && channel) dispatcher.dispatch({
            type: "CREATE_PENDING_REPLY", message: message as any, channel, showMentionToggle: true,
            shouldMention: options.allowedMentions?.replied_user !== false,
        });
    }, 0);
};

/** What of a message its text's encryption does not cover. */
const uncovered = (p: Extract<Plan, { kind: "encrypt" }>, options: any): string | null => {
    const uploads: Upload[] = options?.attachmentsToUpload ?? [];
    return options?.scheduledTimestamp != null ? "scheduled messages cannot be encrypted"
        : options?.poll != null ? "polls cannot be encrypted"
        : (options?.flags ?? 0) & VOICE_MESSAGE ? "voice messages cannot be encrypted"
        : uploads.some((u) => !u.ENCRYPTED_FILE) ? "a file was added before encryption was turned on; add it again"
        : uploads.some((u) => u.ENCRYPTED_HASH !== p.hash) ? "a file was encrypted with another key; add it again"
        : null;
};

export const hookSend = (gate: Gate, api: BetterDiscord.BdApi): void => {
    const { queue, actions, cloudUpload, cloudHelper, uploader, http } = gate.discord;
    const patch = api.Patcher as any;
    /** whether a channel is encrypted, unlocked or not */
    const closed = (channelId: string): boolean => gate.ctx
        ? encrypts(gate.ctx.store.state, gate.discord, channelId) : gate.shut(channelId);

    patch.instead(queue, "enqueue", (self: unknown, args: any[], original: Function) => {
        const packet: Packet = args[0];
        const send = (p: Packet) => original.apply(self, [p, ...args.slice(1)]);
        const channelId = packet?.message?.channelId;
        if (!channelId) return send(packet);
        const { ctx } = gate;
        const content = packet.message!.content;
        const fail = (err: unknown) => { refuse(gate, err); drawnAsFailed(gate, packet); };
        const edited = packet.type === EDIT ? String(packet.message!.messageId ?? "") : undefined;
        if (ctx === null)
            return gate.shut(channelId) || edited !== undefined && (gate.held.has(edited) || markRegex.test(content ?? ""))
                ? fail(LOCKED) : send(packet);
        if (ctx.own.has(packet)) return send(packet);
        const p = plan(ctx, channelId, typeof content === "string" ? content : "", edited);
        if (p.kind === "as it is") return send(packet);
        return (typeof content === "string" ? encryptPacket(ctx, packet, channelId, p)
            : Promise.reject(new Error("there is no text in it"))).then(send, fail);
    });

    // what does not go through the queue, or carries more than its text
    patch.instead(actions, "_sendMessage", (self: unknown, args: any[], original: Function) => {
        const [channelId, message, options] = args;
        const text: string = typeof message?.content === "string" ? message.content : "";
        const { ctx } = gate;
        const p = ctx && plan(ctx, channelId, text);
        const why = ctx === null
            ? (gate.shut(channelId) ? LOCKED.message : null)
            : p?.kind === "encrypt" ? uncovered(p, options) : null;
        if (why === null) return original.apply(self, args);
        refuse(gate, new Error(why));
        putBack(gate, channelId, text, options,
            (options?.attachmentsToUpload ?? []).filter((u: Upload) => p?.kind === "encrypt" && u.ENCRYPTED_HASH === p.hash));
        return Promise.resolve();
    });

    // a forum post's first message is sent with the post, past all of that
    patch.instead(http, "post", (self: unknown, args: any[], original: Function) => {
        const { url, body } = args[0] ?? {};
        const forum = typeof url === "string" ? threadsRegex.exec(url)?.[1] : undefined;
        if (forum === undefined || body?.message === undefined || !closed(forum)) return original.apply(self, args);
        const err = new Error("forum posts cannot be encrypted");
        refuse(gate, err);
        return Promise.reject(err);
    });

    // Files. One is encrypted when Discord starts uploading it, and goes up in
    // that form under a name that is encrypted too.
    patch.instead(cloudUpload.prototype, "upload", (self: Upload, args: any[], original: Function) => {
        const upload = () => original.apply(self, args);
        if (!closed(self.channelId)) return upload();
        const { ctx } = gate;
        return (ctx ? encryptUpload(ctx, self) : Promise.reject(LOCKED)).then(({ file, hash }) => {
            self.ENCRYPTED_FILE = file;
            self.ENCRYPTED_HASH = hash;
            // neither converted, nor described, nor fingerprinted
            self.allowOptimization = false;
            self.mimeType = "application/octet-stream";
            self._originalMd5 = null;
            self.currentSize = self.preCompressionSize = file.size;
            return upload();
        }).catch((err: unknown) => {
            refuse(gate, err);
            gate.discord.dispatcher.dispatch({ type: "UPLOAD_ATTACHMENT_REMOVE_FILE", channelId: self.channelId, id: (self as any).id, draftType: DRAFT });
        });
    });
    if (typeof cloudUpload.prototype.buildOriginalMd5Headers === "function")
        patch.instead(cloudUpload.prototype, "buildOriginalMd5Headers", (self: Upload, args: any[], original: Function) =>
            original.apply(self.ENCRYPTED_FILE ? Object.assign(Object.create(self), { _originalMd5: null }) : self, args));
    patch.after(cloudHelper, "getUploadPayload", (_: unknown, [upload]: [Upload], result: any) => {
        const file = upload?.ENCRYPTED_FILE;
        return file ? { id: result.id, is_clip: false, filename: file.name, file_size: file.size } : result;
    });
    patch.instead(cloudUpload.prototype, "uploadFileToCloud", (self: Upload, args: any[], original: Function) => {
        const file = self.ENCRYPTED_FILE;
        if (!file) return original.apply(self, args);
        const { item } = self;
        self.item = { ...item, file };
        try { return original.apply(self, args); } finally { self.item = item; }
    });
    patch.instead(uploader.prototype, "uploadFiles", (self: unknown, args: any[], original: Function) => {
        const uploads: Upload[] = args[0] ?? [];
        if (uploads.some((u) => !u.ENCRYPTED_FILE && closed(u.channelId))) {
            const err = new Error("a file was added before encryption was turned on; add it again");
            refuse(gate, err);
            return Promise.reject(err);
        }
        for (const u of uploads)
            if (u.ENCRYPTED_FILE) {
                u.filename = u.ENCRYPTED_FILE.name;
                u.spoiler = false;              // the encrypted name says it
                u.item = { ...u.item, file: u.ENCRYPTED_FILE };
                u.description = u.clip = u.mimeType = u.durationSecs = u.waveform = undefined;
            }
        return original.apply(self, args);
    });
};
