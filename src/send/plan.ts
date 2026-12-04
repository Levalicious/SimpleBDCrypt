/** What is to happen to a message before it is sent. */
import type { Context } from "../context";
import { EDIT, SEND, type Packet, type Upload } from "../discord";
import { configure, encrypts, newConfig } from "../channels";
import { key as keyOf } from "../keys";
import { encode } from "../message";

const MAX_LENGTH = 2000;
const VOICE_MESSAGE = 1 << 13;
/** The mark a decrypted message is shown with, as it is or as the edit box has it. */
export const markRegex = /^(?:<:ENC(?:_\w*)?:\d{1,20}>|:ENC(?:_\w*)?:)\u2063?\s*/;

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

export const encryptPacket = (ctx: Context, packet: Packet, channelId: string, p: Extract<Plan, { kind: "encrypt" }>): Promise<Packet> => {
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

/** What of a message its text's encryption does not cover. */
export const uncovered = (p: Extract<Plan, { kind: "encrypt" }>, options: any): string | null => {
    const uploads: Upload[] = options?.attachmentsToUpload ?? [];
    return options?.scheduledTimestamp != null ? "scheduled messages cannot be encrypted"
        : options?.poll != null ? "polls cannot be encrypted"
        : (options?.flags ?? 0) & VOICE_MESSAGE ? "voice messages cannot be encrypted"
        : uploads.some((u) => !u.ENCRYPTED_FILE) ? "a file was added before encryption was turned on; add it again"
        : uploads.some((u) => u.ENCRYPTED_HASH !== p.hash) ? "a file was encrypted with another key; add it again"
        : null;
};
