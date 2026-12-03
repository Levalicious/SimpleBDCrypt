/**
 * Key exchange: what is said in DMs to agree on keys. The messages are
 * SimpleDiscordCrypt's, so either side may be running it.
 */
import crypt from "./crypt";
import { util } from "./util";
import { scope, type Context } from "./context";
import { DM, configure, newConfig, stopWaiting } from "./channels";
import { SEND, formatDescriptor, nameOf, nonce, type Message, type Packet, type User } from "./discord";
import { key as keyOf, keyBytes, saveKey, sharedSecret, trusts, unlock } from "./keys";
import { INVALID, property, system } from "./message";
import {
    CONVERSATION, GROUP, KEY_TYPE_NAMES, PERSONAL, after, both, changed, drop, give, inDb, inSession, look, put,
    type Apply, type KeyType, type Tx,
} from "./state";

const UNKNOWN_KEY = "```fix\n-----SYSTEM MESSAGE WITH UNKNOWN KEY-----\n```";
const INVALID_SYSTEM = INVALID.replace("ENCRYPTED MESSAGE", "SYSTEM MESSAGE");
const BLOCKED = "```fix\n-----SYSTEM MESSAGE BLOCKED-----\n```";

const field = (name: string, value: string): string => `*${name}*: \`${value}\``;
const bytesField = (name: string, bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): string =>
    field(name, util.PayloadEncode(bytes));

/** Sends a system message. Resolves once Discord has it; rejects if it refuses. */
export const sendSystem = (ctx: Context, channelId: string, fields: string[]): Promise<void> =>
    new Promise((resolve, reject) => {
        const packet: Packet = {
            type: SEND, message: { channelId, nonce: nonce(), content: system(fields.join("\n")) },
        };
        ctx.own.add(packet);
        ctx.discord.queue.enqueue(packet, (result) => result?.ok === false
            ? reject(new Error("Discord refused a key-exchange message")) : resolve());
    });

/** Adds sending a system message; if that fails, the change `undo` is made. */
const saying = <T>(ctx: Context, tx: Tx<T>, channelId: string, fields: string[], undo?: Apply): Tx<T> =>
    after(tx, () => sendSystem(ctx, channelId, fields), undo);

const friendsOnly = (ctx: Context): boolean => /friend/i.test(ctx.store.db.autoKeyExchange);
const unknown = (ctx: Context, user: User): boolean =>
    friendsOnly(ctx) && !ctx.discord.relationships.isFriend(user.id);

const allow = (userId: string): Apply => inSession((s) => ({ ...s, whitelist: put(s.whitelist, userId, true) }));
const disallow = (userId: string): Apply => inSession((s) => ({ ...s, whitelist: drop(s.whitelist, userId) }));

// --- what is under way ---------------------------------------------------------------

const isOngoing = (ctx: Context, id: string): boolean => id in ctx.store.session.ongoing;
const begin = (ctx: Context, id: string): void =>
    ctx.store.apply(inSession((s) => ({ ...s, ongoing: put(s.ongoing, id, true) })));
const end = (ctx: Context, id: string): void =>
    ctx.store.apply(inSession((s) => ({ ...s, ongoing: drop(s.ongoing, id) })));

/**
 * Asks, unless the message that led to it is deleted or the key arrives first,
 * which counts as no and lets it be asked again. Refused, it is not asked again.
 */
const askOnce = (ctx: Context, id: string, text: string, ontop: boolean, messageId: string, keyHash: string): Promise<boolean> => {
    begin(ctx, id);
    return scope(ctx.signal, (signal, cancel) => {
        const overtaken = () => { end(ctx, id); cancel(); };
        ctx.bus.next("deleted", messageId, signal).then(overtaken, () => undefined);
        ctx.bus.next("keyShared", keyHash, signal).then(overtaken, () => undefined);
        return ctx.ask(text, ontop, signal);
    });
};

export type Started = "no" | "started" | "already";

/** What led to an exchange by itself: a message under a key that is not known. */
export interface Cause { readonly messageId: string; readonly keyHash: string }

export const startExchange = (ctx: Context, user: User, cause?: Cause): Promise<Started> => {
    const { discord, store } = ctx;
    if (user.id === discord.users.getCurrentUser().id) return Promise.resolve("no");
    const known = discord.channels.getDMFromUserId(user.id);
    const id = "exchange:" + user.id;
    const config = known !== undefined ? store.db.channels[known] : undefined;
    if (cause && config && ((config.s ?? 0) > 0 || config.w)) return Promise.resolve("already");
    if (cause && unknown(ctx, user) && isOngoing(ctx, id)) return Promise.resolve("no");
    const agreed = cause && unknown(ctx, user)
        ? askOnce(ctx, id, `Would you like to initiate key exchange with ${nameOf(discord, user)}`,
            false, cause.messageId, cause.keyHash)
        : Promise.resolve(true);
    return agreed.then((yes): Started | Promise<Started> => {
        if (!yes) return "no";
        end(ctx, id);
        return (known !== undefined ? Promise.resolve(known) : discord.privateChannels.ensurePrivateChannel(user.id))
            .then((channelId) => store.run((start) => start.then((tx) => saying(ctx,
                changed(tx, both(allow(user.id), configure(discord, channelId, { w: 1 }))), channelId,
                [field("type", "DH KEY"), bytesField("dhKey", util.Base64ToBytes(tx.state.db.dhPublicKey))],
                both(disallow(user.id), stopWaiting(channelId))))))
            .then((): Started => "started");
    });
};

const requestKey = (ctx: Context, hash: string, user: User, cause?: Cause): Promise<boolean> => {
    const { discord, store } = ctx;
    const channelId = discord.channels.getDMFromUserId(user.id);
    if (store.db.keys[hash] || channelId === undefined) return Promise.resolve(false);
    const id = "request:" + hash + user.id;
    const config = store.db.channels[channelId];
    if (cause && config?.w) return Promise.resolve(false);
    const mustAsk = cause !== undefined && unknown(ctx, user);
    if (mustAsk && (isOngoing(ctx, id) || isOngoing(ctx, "exchange:" + user.id))) return Promise.resolve(false);
    const agreed = mustAsk && !(config && trusts(store.db, config.k))
        ? askOnce(ctx, id, `Would you like to request key from ${nameOf(discord, user)}`, true, cause.messageId, hash)
        : Promise.resolve(true);
    return agreed.then((yes) => {
        if (!yes) return false;
        end(ctx, id);
        return store.run((start) => start.then((tx) => saying(ctx,
            changed(tx, both(allow(user.id), configure(discord, channelId, { w: 1 }))), channelId,
            [field("type", "KEY REQUEST"), bytesField("requestedKey", util.Base64ToBytes(hash))],
            both(disallow(user.id), stopWaiting(channelId))))).then(() => true);
    });
};

/**
 * Gets a key from whoever used it: an exchange first, if there was none, and
 * then the key. Resolves when there is nothing more to wait for.
 */
export const obtainKey = (ctx: Context, hash: string, user: User, messageId: string): Promise<void> => {
    const id = "obtain:" + hash + user.id;
    if (isOngoing(ctx, id)) return Promise.resolve();
    const cause: Cause = { messageId, keyHash: hash };
    return scope(ctx.signal, (signal) => {
        // listened for before anything is sent, so no answer comes too early
        const exchanged = ctx.bus.next("exchanged", user.id, signal);
        const shared = ctx.bus.next("keyShared", hash, signal);
        exchanged.catch(() => undefined);
        shared.catch(() => undefined);
        return startExchange(ctx, user, cause).then((started) => {
            if (started === "no" || isOngoing(ctx, id)) return undefined;
            begin(ctx, id);
            return (started === "started" ? exchanged : Promise.resolve())
                .then(() => requestKey(ctx, hash, user, started === "started" ? undefined : cause))
                .then((requested) => requested ? shared : undefined)
                .finally(() => end(ctx, id));
        });
    });
};

// --- sharing -----------------------------------------------------------------------------

/** Shares a key in a DM. `asked`: who requested it, and whether that needs a yes. */
export const shareKey = (ctx: Context, hash: string, channelId: string, asked?: { user: User; mustAsk: boolean }): Promise<void> => {
    const { discord, store } = ctx;
    const entry = store.db.keys[hash];
    const answer = (status: string) => sendSystem(ctx, channelId, [field("type", "KEY SHARE"), field("status", status)]);
    if (!entry) return answer("NOT FOUND");
    const config = store.db.channels[channelId];
    const agreed = asked && (asked.mustAsk || entry.h) && !(config && trusts(store.db, config.k))
        ? scope(ctx.signal, (signal) => ctx.ask(
            `Would you like to share key "${formatDescriptor(discord, entry.d)}" with ${nameOf(discord, asked.user)}`,
            true, signal))
        : Promise.resolve(true);
    return agreed.then((yes) => yes ? sendKey(ctx, hash, channelId) : answer("DENIED"));
};

const sendKey = (ctx: Context, hash: string, channelId: string): Promise<void> => {
    const { discord } = ctx;
    return ctx.store.run((start) => start
        .then((tx) => changed(tx, configure(discord, channelId, {})))
        .then(look((state) => {
            const entry = state.db.keys[hash];
            if (!entry) throw new Error("the key is gone");
            const under = state.db.channels[channelId].k;
            return Promise.all([keyOf(state, under), unlock(state, entry.k)])
                .then(([key, bytes]) => key ? crypt.aes.encrypt(key, bytes)
                    : Promise.reject(new Error("the channel's key is missing")))
                .then((shared) => ({ state, entry, under, shared }));
        }))
        .then((tx) => {
            const { state, entry, under, shared } = tx.value;
            const own = hash === state.db.personalKeyHash;
            const fields = [
                field("type", "KEY SHARE"), field("status", "OK"),
                bytesField("key", util.Base64ToBytes(under)), bytesField("sharedKey", shared),
                field("keyType", own ? "PERSONAL" : KEY_TYPE_NAMES[entry.t]),
                field("keyDescriptor", own ? `<@${discord.users.getCurrentUser().id}>'s personal key` : entry.d),
            ];
            if (!own && entry.t === GROUP) {
                if (entry.h) fields.push(field("keyHidden", "YES"));
                const channels = Object.entries(state.db.channels)
                    .filter(([id, c]) => c.k === hash && (discord.channels.getChannel(id)?.type ?? DM) !== DM)
                    .map(([id]) => id).slice(0, 20);
                fields.push(field("sharedChannels", JSON.stringify(channels)));
            }
            return saying(ctx, changed(give(tx, undefined), stopWaiting(channelId)), channelId, fields);
        }));
};

// --- answering -----------------------------------------------------------------------------

/** What a system message reads as, and what it reads as once it is dealt with. */
export interface Handled { readonly content: string; readonly done: Promise<string | null> }

const TEXTS: Record<string, string> = {
    "DH KEY": "💻 H-hi I would like to know you better",
    "DH RESPONSE": "💻 I like you :3, you can have my number",
    "PERSONAL KEY": "💻 Here is my number, now we can talk any time!!",
    "KEY REQUEST": "💻 Hey, can you tell me what this means?",
};
const STATUS_TEXTS: Record<string, string> = {
    OK: "💻 There you go, take good care of it!",
    DENIED: "💻 That's a secret!!!",
    "NOT FOUND": "💻 Huh? I don't know",
};
const GIVES_A_KEY = ["DH KEY", "DH RESPONSE", "PERSONAL KEY", "KEY SHARE"];

class Unreadable extends Error {}
class KeyMissing extends Error {}

const need = (name: string, text: string): string => {
    const value = property(name, text);
    if (value === null) throw new Unreadable(name);
    return value;
};
const needBytes = (name: string, text: string) => util.PayloadDecode(need(name, text));
const needKey = (bytes: ArrayBuffer): ArrayBuffer => {
    if (bytes.byteLength !== 32) throw new Unreadable("not a key");
    return bytes;
};

/**
 * Deals with a system message. Called in the order messages come, and claims
 * this one at once, so none is acted on twice or after a newer one.
 */
export const handleSystem = (ctx: Context, message: Message, text: string, onKey: (hash: string) => void): Handled | null => {
    const { discord, store } = ctx;
    const channelId = message.channel_id;
    if (discord.channels.getChannel(channelId)?.type !== DM) return null;
    const type = property("type", text) ?? "";
    const status = property("status", text) ?? "";
    const reads = type === "KEY SHARE" ? STATUS_TEXTS[status] : TEXTS[type];
    if (reads === undefined) return { content: INVALID_SYSTEM, done: Promise.resolve(null) };

    const time = new Date(message.timestamp ?? 0).getTime();
    const last = store.db.channels[channelId]?.s;
    const isNew = last === undefined || time > last;
    store.apply(configure(discord, channelId, isNew ? { s: time } : {}));

    const user = message.author;
    const config = store.db.channels[channelId];
    const ignored = !isNew || user === undefined || user.id === discord.users.getCurrentUser().id
        || (store.db.isSecondary && !store.session.whitelist[user.id]
            && (type !== "KEY SHARE" || !trusts(store.db, config.k)))
        || (type === "KEY SHARE" && status !== "OK");
    if (ignored) return { content: reads, done: Promise.resolve(null) };

    const stranger = unknown(ctx, user);
    const mustAsk = stranger && GIVES_A_KEY.includes(type) && !store.session.whitelist[user.id];
    const agreed = mustAsk
        ? scope(ctx.signal, (signal) => ctx.ask(
            `Would you like to accept key exchange from ${nameOf(discord, user)}`, true, signal))
        : Promise.resolve(true);
    const done = agreed.then((yes): string | null | Promise<string | null> => {
        if (!yes) return null;
        if (mustAsk) store.apply(allow(user.id));
        return answer(ctx, { type, text, channelId, user, stranger }, onKey).then(
            () => mustAsk ? reads : null,
            (err) => {
                ctx.log("system message", type, err);
                return err instanceof KeyMissing ? UNKNOWN_KEY : INVALID_SYSTEM;
            });
    });
    return { content: mustAsk ? BLOCKED : reads, done };
};

interface Received { type: string; text: string; channelId: string; user: User; stranger: boolean }

const answer = (ctx: Context, m: Received, onKey: (hash: string) => void): Promise<void> =>
    Promise.resolve().then(() => {
        switch (m.type) {
            case "DH KEY": return onDhKey(ctx, m, onKey);
            case "DH RESPONSE": return onDhResponse(ctx, m, onKey);
            case "PERSONAL KEY": return onPersonalKey(ctx, m, onKey);
            case "KEY REQUEST": return onKeyRequest(ctx, m);
            default: return onKeyShare(ctx, m, onKey);
        }
    });

/** The key agreed on with someone, saved as the DM's. */
const agree = (ctx: Context, m: Received, tx: Tx<void>, remotePublic: Uint8Array<ArrayBuffer>): Promise<Tx<{ hash: string; key: CryptoKey }>> =>
    sharedSecret(tx.state, remotePublic).then((secret) => Promise.all([
        Promise.resolve(saveKey<void>(secret, CONVERSATION, `DM key with <@${m.user.id}>`)(tx)),
        crypt.aes.importKey(secret),
    ])).then(([saved, key]) => give(
        changed(saved, configure(ctx.discord, m.channelId, { k: saved.value })), { hash: saved.value, key }));

const announce = (ctx: Context, hash: string, onKey: (hash: string) => void): void => {
    ctx.bus.fire("keyShared", hash);
    onKey(hash);
};

const ownPersonal = (tx: Tx<unknown>): Promise<ArrayBuffer | Uint8Array<ArrayBuffer>> =>
    keyBytes(tx.state, tx.state.db.personalKeyHash)
        .then((bytes) => bytes ?? Promise.reject(new Error("no personal key")));

const onDhKey = (ctx: Context, m: Received, onKey: (hash: string) => void): Promise<void> => {
    const remote = needBytes("dhKey", m.text);
    return ctx.store.run((start) => start
        .then((tx) => agree(ctx, m, tx, remote))
        .then((tx) => ownPersonal(tx)
            .then((bytes) => crypt.aes.encrypt(tx.value.key, bytes))
            .then((personal) => {
                const told = after(changed(tx, configure(ctx.discord, m.channelId, { w: 1 })),
                    () => announce(ctx, tx.value.hash, onKey));
                return give(saying(ctx, told, m.channelId, [
                    field("type", "DH RESPONSE"),
                    bytesField("dhKey", util.Base64ToBytes(tx.state.db.dhPublicKey)),
                    bytesField("personalKey", personal),
                ], stopWaiting(m.channelId)), undefined);
            })));
};

const onDhResponse = (ctx: Context, m: Received, onKey: (hash: string) => void): Promise<void> => {
    const remote = needBytes("dhKey", m.text);
    const theirs = needBytes("personalKey", m.text);
    return ctx.store.run((start) => start
        .then((tx) => agree(ctx, m, tx, remote))
        .then((tx) => Promise.all([
            crypt.aes.decrypt(tx.value.key, theirs).then(needKey),
            ownPersonal(tx).then((bytes) => crypt.aes.encrypt(tx.value.key, bytes)),
        ]).then(([personal, own]) => Promise.resolve(
            saveKey(personal, PERSONAL, `<@${m.user.id}>'s personal key`)(tx))
            .then((saved) => {
                const told = after(changed(saved, stopWaiting(m.channelId)), () => {
                    announce(ctx, tx.value.hash, onKey);
                    announce(ctx, saved.value, onKey);
                });
                const said = saying(ctx, told, m.channelId, [
                    field("type", "PERSONAL KEY"),
                    bytesField("key", util.Base64ToBytes(tx.value.hash)),
                    bytesField("personalKey", own),
                ]);
                return give(after(said, () => ctx.bus.fire("exchanged", m.user.id)), undefined);
            }))));
};

/** Something encrypted under a key both sides have. */
const underSharedKey = (tx: Tx<unknown>, hash: string, data: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> =>
    keyOf(tx.state, hash)
        .then((key) => key ?? Promise.reject(new KeyMissing(hash)))
        .then((key) => crypt.aes.decrypt(key, data))
        .then(needKey);

const onPersonalKey = (ctx: Context, m: Received, onKey: (hash: string) => void): Promise<void> => {
    const hash = util.BytesToBase64(needBytes("key", m.text));
    const theirs = needBytes("personalKey", m.text);
    return ctx.store.run((start) => start
        .then((tx) => underSharedKey(tx, hash, theirs)
            .then((personal) => saveKey<void>(personal, PERSONAL, `<@${m.user.id}>'s personal key`)(tx)))
        .then((tx) => give(after(changed(tx, both(stopWaiting(m.channelId), disallow(m.user.id))), () => {
            announce(ctx, tx.value, onKey);
            ctx.bus.fire("exchanged", m.user.id);
        }), undefined)));
};

const onKeyRequest = (ctx: Context, m: Received): Promise<void> => {
    const hash = util.BytesToBase64(needBytes("requestedKey", m.text));
    // not waited for: it may have to be asked about
    shareKey(ctx, hash, m.channelId, { user: m.user, mustAsk: m.stranger })
        .catch((err) => ctx.log("sharing a key", err));
    return Promise.resolve();
};

const TYPES: Record<string, KeyType> = { GROUP, CONVERSATION, PERSONAL };

const sharedChannels = (text: string): string[] => {
    const json = property("sharedChannels", text);
    const list: unknown = json === null ? [] : JSON.parse(json);
    return Array.isArray(list) ? list.filter((id): id is string => typeof id === "string" && /^\d{1,20}$/.test(id)) : [];
};

const onKeyShare = (ctx: Context, m: Received, onKey: (hash: string) => void): Promise<void> => {
    const hash = util.BytesToBase64(needBytes("key", m.text));
    const shared = needBytes("sharedKey", m.text);
    const type = TYPES[need("keyType", m.text)];
    if (type === undefined) throw new Unreadable("keyType");
    const given = need("keyDescriptor", m.text);
    const descriptor = type === GROUP ? given : `${given} by <@${m.user.id}>`;
    const hidden = property("keyHidden", m.text) === "YES";
    const channels = type === GROUP ? sharedChannels(m.text) : [];
    return ctx.store.run((start) => start
        .then((tx) => underSharedKey(tx, hash, shared)
            .then((bytes) => saveKey<void>(bytes, type, descriptor, hidden)(tx)))
        .then((tx) => {
            const use: Apply = inDb((db) => channels.reduce((acc, id) => {
                const config = acc.channels[id];
                if (!config)
                    return { ...acc, channels: put(acc.channels, id, newConfig(ctx.discord, acc, id, { k: tx.value })) };
                return trusts(acc, hash) && acc.keys[config.k]?.t === GROUP
                    ? { ...acc, channels: put(acc.channels, id, { ...config, k: tx.value }) } : acc;
            }, db));
            return give(after(changed(tx, both(stopWaiting(m.channelId), disallow(m.user.id), use)),
                () => announce(ctx, tx.value, onKey)), undefined);
        }));
};
