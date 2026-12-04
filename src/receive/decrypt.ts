/** What an encrypted message turns into. */
import { scope, sleep, type Context } from "../context";
import { can, formatDescriptor, guildRoles, type Message } from "../discord";
import { obtainKey } from "../exchange";
import { loadAll, loadEmbed, openAttachment, type Load } from "../files";
import { key as keyOf, seen } from "../keys";
import { embedLinks } from "../links";
import { INVALID, UNKNOWN_KEY, decode, parse, type Parsed } from "../message";
import { after, change, fork, give, look, type State, type Step } from "../state";
import { compareKeys, watchKey } from "./keychange";
import { shown, update, whenShown } from "./shown";

const KEY_WAIT = 3000;
const MENTION_EVERYONE = 0x20000n;

const ENC = "<:ENC:465534298662109185>";
const SMALL = "⁣"; //invisible separator at the end to make the emoji smaller
const everyoneRegex = /(?<!https?:\/\/[^\s]*)@(?:everyone|here)/;
const roleRegex = /<@&(\d{16,20})>/g;

type Encrypted = Extract<Parsed, { kind: "encrypted" }>;

/** Whom a text mentions, which Discord could not tell. */
const mentions = (ctx: Context, message: Message, text: string): Partial<Message> => {
    const { discord } = ctx;
    const me = discord.users.getCurrentUser();
    if (text.includes(`<@${me.id}>`) || text.includes(`<@!${me.id}>`)) return { mentions: [me] };
    const channel = discord.channels.getChannel(message.channel_id);
    const guildId = message.guild_id ?? channel?.guild_id;
    if (message.author === undefined || guildId == null || channel === undefined) return {};
    const everyone = everyoneRegex.test(text);
    const roles = [...text.matchAll(roleRegex)].map((m) => m[1]);
    if (!everyone && !roles.length) return {};
    const allowed = can(discord, MENTION_EVERYONE, message.author, channel);
    const known = guildRoles(discord, guildId);
    return {
        ...(everyone && { mention_everyone: allowed }),
        ...(roles.length && { mention_roles: allowed ? roles : roles.filter((id) => known[id]?.mentionable) }),
    };
};

/** Notes that a key is in use, and how it compares with the channel's. */
const noted = <A>(ctx: Context, message: Message, hash: string): Step<A, A> => (tx) =>
    watchKey<A>(ctx, message, hash)(tx)
        .then(change(() => seen(hash, Date.now()), true));

/** The key has not come: the message says so, and is decrypted when it does. */
const withoutKey = (ctx: Context, message: Message, hash: string): Step<unknown, Message> => (tx) =>
    Promise.resolve(give(
        after(tx, () => whenShown(ctx, message.id, () => waitFor(ctx, message, hash))),
        { ...message, content: UNKNOWN_KEY, embeds: [], attachments: [] }));

const waitFor = (ctx: Context, message: Message, hash: string): void => {
    const list = ctx.waiting.get(hash) ?? [];
    ctx.waiting.set(hash, [...list.filter((m) => m.id !== message.id), message]);
    if (ctx.store.db.keys[hash]) decryptWaiting(ctx, hash);     // it came meanwhile
};

/** It is not what it should be: the message says so. */
const unreadable = (message: Message): Step<unknown, Message> => (tx) =>
    Promise.resolve(give(tx, { ...message, content: INVALID, embeds: [], attachments: [] }));

/** The mark in front of a text, which names its key if that is not the channel's. */
const markOf = (ctx: Context, state: State, message: Message, hash: string): string => {
    const { entry, different } = compareKeys(state, hash, message.channel_id);
    const name = formatDescriptor(ctx.discord, entry.d).replace(/ /g, "_").replace(/\W/g, "");
    return different ? `<:ENC_${name}:611264394747183115>` : ENC;
};

/** A message as it is first shown, and what of it is still to be loaded. */
interface Ready { readonly message: Message; readonly loads: readonly Load[] }

/** `brief`: without its files. */
const readable = (ctx: Context, message: Message, hash: string, key: CryptoKey, text: string, brief: boolean): Step<unknown, Ready> =>
    look((state) => {
        const mark = markOf(ctx, state, message, hash);
        const linked = text === "" ? [] : embedLinks(text);
        const base: Message = {
            ...message, ...(text === "" ? {} : mentions(ctx, message, text)),
            content: text === "" ? mark + SMALL : mark + text,
        };
        const files = brief ? [] : message.attachments ?? [];
        return Promise.all(files.map((f) => openAttachment(ctx, key, hash, message, f))).then((opened) => ({
            message: {
                ...base,
                embeds: [...linked.map((l) => l.embed), ...opened.flatMap((o) => o.embed ?? [])],
                ...(!brief && { attachments: opened.flatMap((o) => o.attachment ?? []) }),
            },
            loads: [
                ...linked.flatMap((l) => l.load ? [loadEmbed(l.embed, l.load)] : []),
                ...opened.flatMap((o) => o.load ?? []),
            ],
        }));
    });

/** Loads the rest of a message once it is shown. */
const loadRest = (ctx: Context, brief: boolean): Step<Ready, Message> => (tx) => {
    const { message, loads } = tx.value;
    const shows = { embeds: message.embeds ?? [], attachments: brief ? [] : message.attachments ?? [] };
    const load = () => {
        loadAll(ctx, shows, loads, (now) => update(ctx, {
            ...message, embeds: [...now.embeds], ...(!brief && { attachments: [...now.attachments] }),
        })).catch(() => undefined);
    };
    return Promise.resolve(give(
        loads.length === 0 ? tx : after(tx, () => whenShown(ctx, message.id, load)), message));
};

const withKey = (ctx: Context, message: Message, { hash, body }: Encrypted, key: CryptoKey, brief: boolean): Step<unknown, Message> => (tx) =>
    decode(key, body).then(
        (text) => readable(ctx, message, hash, key, text, brief)(tx)
            .then(noted(ctx, message, hash))
            .then(loadRest(ctx, brief)),
        () => unreadable(message)(tx)
            .then(noted(ctx, message, hash)));

const decrypt = (ctx: Context, message: Message, parsed: Encrypted, brief: boolean): Step<unknown, Message> => (tx) => {
    ctx.encrypted.add(message.id);
    return keyOf(tx.state, parsed.hash)
        .then((key) => key === null
            ? withoutKey(ctx, message, parsed.hash)(tx)
            : withKey(ctx, message, parsed, key, brief)(tx));
};

/** A message that stays as it is. */
export const asItIs = <A>(message: Message): Step<A, Message> => (tx) => Promise.resolve(give(tx, message));

/** A message as it is to be shown, with the one it replies to. */
export const decryptAll = (ctx: Context, message: Message, brief = false): Step<unknown, Message> => (tx) => {
    const parsed = parse(message);
    const reply = message.referenced_message;
    const own: Step<unknown, Message> = parsed?.kind === "encrypted"
        ? decrypt(ctx, message, parsed, brief) : asItIs(message);
    if (!reply || parse(reply)?.kind !== "encrypted") return own(tx);
    return fork([own, decryptAll(ctx, reply, true)])(tx)
        .then(look((_, [shownMessage, referenced_message]) => ({ ...shownMessage, referenced_message })));
};

// --- messages the key of which is not here ------------------------------------------

/**
 * Gives a missing key a little time to be got from the message's author.
 * Resolves to whether the message was deleted meanwhile.
 */
export const awaitKey = (ctx: Context, message: Message): Promise<boolean> => {
    const parsed = parse(message);
    const { author } = message;
    if (parsed?.kind !== "encrypted" || ctx.store.db.keys[parsed.hash] || author === undefined
        || ctx.store.db.isSecondary) return Promise.resolve(false);
    return scope(ctx.signal, (signal) => {
        const deleted = ctx.bus.next("deleted", message.id, signal).then(() => true);
        const shared = ctx.bus.next("keyShared", parsed.hash, signal).then(() => false);
        const late = sleep(KEY_WAIT, signal).then(() => false);
        for (const p of [deleted, shared, late]) p.catch(() => undefined);
        obtainKey(ctx, parsed.hash, author, message.id)
            .catch((err) => { if (!ctx.signal.aborted) ctx.log("getting a key", err); });
        return Promise.race([deleted, shared, late]);
    });
};

/** Decrypts the messages that waited for a key, all at the same time. */
export const decryptWaiting = (ctx: Context, hash: string): void => {
    const messages = ctx.waiting.get(hash) ?? [];
    ctx.waiting.delete(hash);
    for (const message of messages)
        ctx.store.run((start) => start.then(decryptAll(ctx, message)))
            .then((ready) => { update(ctx, ready); shown(ctx, [ready]); return undefined; })
            .catch((err) => ctx.log("waiting message", err));
};
