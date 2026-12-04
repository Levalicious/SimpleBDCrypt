/**
 * Key exchange: what is said in DMs to agree on keys. The messages are
 * SimpleDiscordCrypt's, so either side may be running it.
 */
import crypt from "./crypt";
import { util, type Bytes, type ByteSource } from "./util";
import { scope, type Context } from "./context";
import { DM, configure, newConfig, stopWaiting } from "./channels";
import { SEND, formatDescriptor, nameOf, nonce, type Message, type Packet, type User } from "./discord";
import { key as keyOf, keyBytes, saveKey, sharedSecret, trusts, unlock } from "./keys";
import { INVALID, property, system } from "./message";
import {
    CONVERSATION, GROUP, KEY_TYPE_NAMES, PERSONAL, after, both, change, changed, drop, effect, forget, give, inDb,
    inSession, look, put, type Apply, type KeyEntry, type KeyType, type State, type Step,
} from "./state";

const UNKNOWN_KEY = "```fix\n-----SYSTEM MESSAGE WITH UNKNOWN KEY-----\n```";
const INVALID_SYSTEM = INVALID.replace("ENCRYPTED MESSAGE", "SYSTEM MESSAGE");
const BLOCKED = "```fix\n-----SYSTEM MESSAGE BLOCKED-----\n```";

const field = (name: string, value: string): string => `*${name}*: \`${value}\``;
const bytesField = (name: string, bytes: ByteSource): string =>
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

/** A step that sends a system message; if that fails, the change `undo` is made. */
const say = <A>(ctx: Context, channelId: string, fields: (state: State, value: A) => string[], undo?: Apply): Step<A, A> =>
    (tx) => {
        const said = fields(tx.state, tx.value);
        return Promise.resolve(after(tx, () => sendSystem(ctx, channelId, said), undo));
    };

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

/** Asks if there is a reason to. */
const agreed = <T>(why: T | false | undefined, ask: (why: T) => Promise<boolean>): Promise<boolean> =>
    why ? ask(why) : Promise.resolve(true);

/** Sends something to which an answer is expected, and lets its sender in. */
const sayAndWait = (ctx: Context, userId: string, channelId: string, fields: (state: State) => string[]): Promise<void> =>
    ctx.store.run((start) => start
        .then(change(() => both(allow(userId), configure(ctx.discord, channelId, { w: 1 }))))
        .then(say(ctx, channelId, fields, both(disallow(userId), stopWaiting(channelId)))));

export type Started = "no" | "started" | "already";

/** What led to an exchange by itself: a message under a key that is not known. */
export interface Cause { readonly messageId: string; readonly keyHash: string }

const exchangeId = (userId: string): string => "exchange:" + userId;

/** `known` is the DM with them, if there is one already. */
const sendDhKey = (ctx: Context, userId: string, known: string | undefined): Promise<void> =>
    (known !== undefined ? Promise.resolve(known) : ctx.discord.privateChannels.ensurePrivateChannel(userId))
        .then((channelId) => sayAndWait(ctx, userId, channelId, ({ db }) => [
            field("type", "DH KEY"),
            bytesField("dhKey", util.Base64ToBytes(db.dhPublicKey)),
        ]));

export const startExchange = (ctx: Context, user: User, cause?: Cause): Promise<Started> => {
    const { discord, store } = ctx;
    if (user.id === discord.users.getCurrentUser().id) return Promise.resolve("no");
    const known = discord.channels.getDMFromUserId(user.id);
    const id = exchangeId(user.id);
    const config = known !== undefined ? store.db.channels[known] : undefined;
    if (cause && config && ((config.s ?? 0) > 0 || config.w)) return Promise.resolve("already");
    const why = cause && unknown(ctx, user) && cause;
    if (why && isOngoing(ctx, id)) return Promise.resolve("no");
    return agreed(why, ({ messageId, keyHash }) => askOnce(ctx, id,
        `Would you like to initiate key exchange with ${nameOf(discord, user)}`, false, messageId, keyHash))
        .then((yes): Started | Promise<Started> => {
            if (!yes) return "no";
            end(ctx, id);
            return sendDhKey(ctx, user.id, known).then(() => "started");
        });
};

const sendRequest = (ctx: Context, hash: string, userId: string, channelId: string): Promise<void> =>
    sayAndWait(ctx, userId, channelId, () => [
        field("type", "KEY REQUEST"),
        bytesField("requestedKey", util.Base64ToBytes(hash)),
    ]);

/** Resolves to whether the key was asked for. */
const requestKey = (ctx: Context, hash: string, user: User, cause?: Cause): Promise<boolean> => {
    const { discord, store } = ctx;
    const channelId = discord.channels.getDMFromUserId(user.id);
    if (store.db.keys[hash] || channelId === undefined) return Promise.resolve(false);
    const id = "request:" + hash + user.id;
    const config = store.db.channels[channelId];
    if (cause && config?.w) return Promise.resolve(false);
    const stranger = cause && unknown(ctx, user) && cause;
    if (stranger && (isOngoing(ctx, id) || isOngoing(ctx, exchangeId(user.id)))) return Promise.resolve(false);
    const why = !(config && trusts(store.db, config.k)) && stranger;
    return agreed(why, ({ messageId }) => askOnce(ctx, id,
        `Would you like to request key from ${nameOf(discord, user)}`, true, messageId, hash))
        .then((yes) => {
            if (!yes) return false;
            end(ctx, id);
            return sendRequest(ctx, hash, user.id, channelId).then(() => true);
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
        const askFor = (started: Started): Promise<void> => {
            begin(ctx, id);
            const fresh = started === "started";
            return (fresh ? exchanged : Promise.resolve())
                .then(() => requestKey(ctx, hash, user, fresh ? undefined : cause))
                .then((requested) => requested ? shared : undefined)
                .finally(() => end(ctx, id));
        };
        return startExchange(ctx, user, cause)
            .then((started) => started === "no" || isOngoing(ctx, id) ? undefined : askFor(started));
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
    const why = asked && (asked.mustAsk || entry.h) && !(config && trusts(store.db, config.k)) ? asked : undefined;
    return agreed(why, ({ user }) => scope(ctx.signal, (signal) => ctx.ask(
        `Would you like to share key "${formatDescriptor(discord, entry.d)}" with ${nameOf(discord, user)}`,
        true, signal)))
        .then((yes) => yes ? sendKey(ctx, hash, channelId) : answer("DENIED"));
};

/** A key on its way to someone, encrypted under their channel's. */
interface Sealed { readonly entry: KeyEntry; readonly under: string; readonly shared: Bytes }

const sealFor = (hash: string, channelId: string): Step<unknown, Sealed> => look((state) => {
    const entry = state.db.keys[hash];
    if (!entry) throw new Error("the key is gone");
    const under = state.db.channels[channelId].k;
    return Promise.all([keyOf(state, under), unlock(state, entry.k)])
        .then(([key, bytes]) => key ? crypt.aes.encrypt(key, bytes)
            : Promise.reject(new Error("the channel's key is missing")))
        .then((shared) => ({ entry, under, shared }));
});

/** The servers' channels a group key is used in. */
const channelsUnder = (ctx: Context, state: State, hash: string): string[] =>
    Object.entries(state.db.channels)
        .filter(([id, c]) => c.k === hash && (ctx.discord.channels.getChannel(id)?.type ?? DM) !== DM)
        .map(([id]) => id).slice(0, 20);

const shareFields = (ctx: Context, hash: string) => (state: State, { entry, under, shared }: Sealed): string[] => {
    const own = hash === state.db.personalKeyHash;
    const group = !own && entry.t === GROUP;
    return [
        field("type", "KEY SHARE"), field("status", "OK"),
        bytesField("key", util.Base64ToBytes(under)), bytesField("sharedKey", shared),
        field("keyType", own ? "PERSONAL" : KEY_TYPE_NAMES[entry.t]),
        field("keyDescriptor", own ? `<@${ctx.discord.users.getCurrentUser().id}>'s personal key` : entry.d),
        ...(group && entry.h ? [field("keyHidden", "YES")] : []),
        ...(group ? [field("sharedChannels", JSON.stringify(channelsUnder(ctx, state, hash)))] : []),
    ];
};

const sendKey = (ctx: Context, hash: string, channelId: string): Promise<void> =>
    ctx.store.run((start) => start
        .then(change(() => configure(ctx.discord, channelId, {})))
        .then(sealFor(hash, channelId))
        .then(say(ctx, channelId, shareFields(ctx, hash)))
        .then(change(() => stopWaiting(channelId)))
        .then(forget));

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
    const failed = (err: unknown): string => {
        ctx.log("system message", type, err);
        return err instanceof KeyMissing ? UNKNOWN_KEY : INVALID_SYSTEM;
    };
    const done = agreed(mustAsk, () => scope(ctx.signal, (signal) => ctx.ask(
        `Would you like to accept key exchange from ${nameOf(discord, user)}`, true, signal)))
        .then((yes) => {
            if (!yes) return null;
            if (mustAsk) store.apply(allow(user.id));
            return answer(ctx, { type, text, channelId, user, stranger, onKey })
                .then(() => mustAsk ? reads : null, failed);
        });
    return { content: mustAsk ? BLOCKED : reads, done };
};

interface Received {
    readonly type: string; readonly text: string; readonly channelId: string;
    readonly user: User; readonly stranger: boolean; readonly onKey: (hash: string) => void;
}

const answer = (ctx: Context, m: Received): Promise<void> =>
    Promise.resolve().then(() => {
        switch (m.type) {
            case "DH KEY": return onDhKey(ctx, m);
            case "DH RESPONSE": return onDhResponse(ctx, m);
            case "PERSONAL KEY": return onPersonalKey(ctx, m);
            case "KEY REQUEST": return onKeyRequest(ctx, m);
            default: return onKeyShare(ctx, m);
        }
    });

// --- the steps of an answer ----------------------------------------------------------------

/** The key agreed on with someone, which is the DM's from then on. */
interface Agreed { readonly hash: string; readonly key: CryptoKey }

const agree = (ctx: Context, m: Received, remotePublic: Bytes): Step<void, Agreed> => (tx) =>
    sharedSecret(tx.state, remotePublic)
        .then((secret) => Promise.all([
            saveKey<void>(secret, CONVERSATION, `DM key with <@${m.user.id}>`)(tx),
            crypt.aes.importKey(secret),
        ]))
        .then(([saved, key]) => give(
            changed(saved, configure(ctx.discord, m.channelId, { k: saved.value })), { hash: saved.value, key }));

/** The user's own personal key, encrypted under the agreed one. */
const sealPersonal = (state: State, key: CryptoKey): Promise<Bytes> =>
    keyBytes(state, state.db.personalKeyHash)
        .then((bytes) => bytes ?? Promise.reject(new Error("no personal key")))
        .then((bytes) => crypt.aes.encrypt(key, bytes));

const withPersonal: Step<Agreed, Agreed & { readonly own: Bytes }> = look((state, agreement) =>
    sealPersonal(state, agreement.key).then((own) => ({ ...agreement, own })));

/** Both personal keys: theirs decrypted, and one's own encrypted. */
const swapPersonal = (theirs: Bytes): Step<Agreed, Agreed & { readonly own: Bytes; readonly personal: ArrayBuffer }> =>
    look((state, agreement) => Promise.all([
        crypt.aes.decrypt(agreement.key, theirs).then(needKey),
        sealPersonal(state, agreement.key),
    ]).then(([personal, own]) => ({ ...agreement, own, personal })));

const savePersonal = (m: Received, bytes: ByteSource) =>
    saveKey<unknown>(bytes, PERSONAL, `<@${m.user.id}>'s personal key`);

/** Something encrypted under a key both sides have. */
const openShared = (hash: string, data: Bytes): Step<unknown, ArrayBuffer> => look((state) =>
    keyOf(state, hash)
        .then((key) => key ?? Promise.reject(new KeyMissing(hash)))
        .then((key) => crypt.aes.decrypt(key, data))
        .then(needKey));

const announce = (ctx: Context, m: Received, hash: string): void => {
    ctx.bus.fire("keyShared", hash);
    m.onKey(hash);
};

/** Says that the exchange with someone is over. */
const exchanged = (ctx: Context, m: Received): void => ctx.bus.fire("exchanged", m.user.id);

/** There is nothing more to come from them. */
const over = (m: Received): Apply => both(stopWaiting(m.channelId), disallow(m.user.id));

// --- the answers -----------------------------------------------------------------------------

const onDhKey = (ctx: Context, m: Received): Promise<void> => {
    const remote = needBytes("dhKey", m.text);
    return ctx.store.run((start) => start
        .then(agree(ctx, m, remote))
        .then(withPersonal)
        .then(change(() => configure(ctx.discord, m.channelId, { w: 1 })))
        .then(effect(({ hash }) => announce(ctx, m, hash)))
        .then(say(ctx, m.channelId, ({ db }, { own }) => [
            field("type", "DH RESPONSE"),
            bytesField("dhKey", util.Base64ToBytes(db.dhPublicKey)),
            bytesField("personalKey", own),
        ], stopWaiting(m.channelId)))
        .then(forget));
};

const onDhResponse = (ctx: Context, m: Received): Promise<void> => {
    const remote = needBytes("dhKey", m.text);
    const theirs = needBytes("personalKey", m.text);
    return ctx.store.run((start) => start
        .then(agree(ctx, m, remote))
        .then(swapPersonal(theirs))
        .then((tx) => savePersonal(m, tx.value.personal)(tx)
            .then((saved) => give(saved, { ...tx.value, saved: saved.value })))
        .then(change(() => stopWaiting(m.channelId)))
        .then(effect(({ hash, saved }) => { announce(ctx, m, hash); announce(ctx, m, saved); }))
        .then(say(ctx, m.channelId, (_, { hash, own }) => [
            field("type", "PERSONAL KEY"),
            bytesField("key", util.Base64ToBytes(hash)),
            bytesField("personalKey", own),
        ]))
        .then(effect(() => exchanged(ctx, m)))
        .then(forget));
};

const onPersonalKey = (ctx: Context, m: Received): Promise<void> => {
    const hash = util.BytesToBase64(needBytes("key", m.text));
    const theirs = needBytes("personalKey", m.text);
    return ctx.store.run((start) => start
        .then(openShared(hash, theirs))
        .then((tx) => savePersonal(m, tx.value)(tx))
        .then(change(() => over(m)))
        .then(effect((saved) => { announce(ctx, m, saved); exchanged(ctx, m); }))
        .then(forget));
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

/** Puts a shared group key in its channels, where it is new or its sender is trusted. */
const useIn = (ctx: Context, channels: readonly string[], from: string, shared: string): Apply => inDb((db) =>
    channels.reduce((acc, id) => {
        const config = acc.channels[id];
        if (!config)
            return { ...acc, channels: put(acc.channels, id, newConfig(ctx.discord, acc, id, { k: shared })) };
        return trusts(acc, from) && acc.keys[config.k]?.t === GROUP
            ? { ...acc, channels: put(acc.channels, id, { ...config, k: shared }) } : acc;
    }, db));

const onKeyShare = (ctx: Context, m: Received): Promise<void> => {
    const hash = util.BytesToBase64(needBytes("key", m.text));
    const data = needBytes("sharedKey", m.text);
    const type = TYPES[need("keyType", m.text)];
    if (type === undefined) throw new Unreadable("keyType");
    const given = need("keyDescriptor", m.text);
    const descriptor = type === GROUP ? given : `${given} by <@${m.user.id}>`;
    const hidden = property("keyHidden", m.text) === "YES";
    const channels = type === GROUP ? sharedChannels(m.text) : [];
    return ctx.store.run((start) => start
        .then(openShared(hash, data))
        .then((tx) => saveKey<unknown>(tx.value, type, descriptor, hidden)(tx))
        .then(change((saved) => both(over(m), useIn(ctx, channels, hash, saved))))
        .then(effect((saved) => announce(ctx, m, saved)))
        .then(forget));
};
