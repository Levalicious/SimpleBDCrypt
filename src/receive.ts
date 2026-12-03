import { scope, sleep, type Context } from "./context";
import type { Gate } from "./gate";
import { configure } from "./channels";
import { can, formatDescriptor, guildRoles, type Event, type Message, type Patching } from "./discord";
import { handleSystem, obtainKey } from "./exchange";
import { loadAll, loadEmbed, openAttachment, type Load } from "./files";
import { key as keyOf, seen } from "./keys";
import { embedLinks } from "./links";
import { INVALID, UNKNOWN_KEY, decode, isEmbedOnlyUpdate, parse, type Parsed } from "./message";
import {
    CONVERSATION, PERSONAL, after, change, changed, fork, give, inSession, look, put,
    type Apply, type KeyWatcher, type State, type Step,
} from "./state";

const IGNORE_AGE = 7 * 24 * 60 * 60 * 1000;
const DIFFERENT_KEY_TRIGGER = 10;
const KEY_WAIT = 3000;
const MENTION_EVERYONE = 0x20000n;

const ENC = "<:ENC:465534298662109185>";
const SMALL = "⁣"; //invisible separator at the end to make the emoji smaller
const everyoneRegex = /(?<!https?:\/\/[^\s]*)@(?:everyone|here)/;
const roleRegex = /<@&(\d{16,20})>/g;

type Encrypted = Extract<Parsed, { kind: "encrypted" }>;

const timeOf = (message: Message): number => new Date(message.timestamp ?? 0).getTime();

// --- what follows once a message is shown ---------------------------------------------

/** Does `f` when Discord has the message: redrawn before, it would be covered. */
const whenShown = (ctx: Context, id: string, f: () => void): void => {
    ctx.followUps.set(id, [...ctx.followUps.get(id) ?? [], f]);
};
const shown = (ctx: Context, messages: readonly Message[]): void => {
    for (const m of messages) {
        if (m.referenced_message) shown(ctx, [m.referenced_message]);
        const list = ctx.followUps.get(m.id) ?? [];
        ctx.followUps.delete(m.id);
        list.forEach((f) => f());
    }
};

// --- what one message turns into ---------------------------------------------------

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

/** How a message's key compares with its channel's. */
const compareKeys = (state: State, hash: string, channelId: string) => {
    const entry = state.db.keys[hash];
    const config = state.db.channels[channelId];
    const own = config && state.db.keys[config.k];
    const personal = entry.t === PERSONAL;
    const different = !config ? !personal
        : hash !== config.k && (!personal || own?.t !== PERSONAL);
    return { entry, config, own, personal, different };
};

/** A channel's count with one more message at `time`. `counts`: it is under another key. */
const counted = (w: KeyWatcher | undefined, counts: boolean, time: number): KeyWatcher => {
    if (!w) return counts ? { different: 1, sameKeyTime: 0 } : { different: 0, sameKeyTime: time };
    if (time <= w.sameKeyTime) return w;
    return counts ? { ...w, different: w.different + 1 } : { different: 0, sameKeyTime: time };
};
const watch = (channelId: string, f: (w: KeyWatcher | undefined) => KeyWatcher): Apply =>
    inSession((s) => ({ ...s, watchers: put(s.watchers, channelId, f(s.watchers[channelId])) }));

/** Counts messages under another key, and asks to change to it after enough. */
const watchKey = <A>(ctx: Context, message: Message, hash: string): Step<A, A> => (tx) => {
    const { channel_id: channelId } = message;
    const { entry, config, own, personal, different } = compareKeys(tx.state, hash, channelId);
    const time = timeOf(message);
    if (time <= Date.now() - IGNORE_AGE) return Promise.resolve(tx);
    const counts = different && !personal && config !== undefined;
    const next = changed(tx, watch(channelId, (w) => counted(w, counts, time)), true);
    if (!counts || own?.t === CONVERSATION || tx.state.db.keyRotators?.[config.k]) return Promise.resolve(next);
    return Promise.resolve(after(next, () => offerAfterEnough(ctx, message, hash, entry.d, config.d ?? "")));
};

const asked = new Set<string>();
export const forgetAsked = (): void => asked.clear();

/** Counts once everything that came together is in. */
const offerAfterEnough = (ctx: Context, message: Message, hash: string, key: string, channel: string): void => {
    const { channel_id: channelId } = message;
    const now = ctx.store.session.watchers[channelId]?.different ?? 0;
    if (now < DIFFERENT_KEY_TRIGGER || asked.has(channelId)) return;
    asked.add(channelId);
    offerKey(ctx, message, hash, key, channel)
        .catch((err) => { if (!ctx.signal.aborted) ctx.log("changing the key", err); });
};

const offerKey = (ctx: Context, message: Message, hash: string, key: string, channel: string): Promise<void> => {
    const { channel_id: channelId } = message;
    return scope(ctx.signal, (signal, cancel) => {
        const startOver = () => {
            ctx.store.apply(watch(channelId, (w) => ({ sameKeyTime: 0, ...w, different: 0 })), true);
            asked.delete(channelId);
            cancel();
        };
        ctx.bus.next("deleted", message.id, signal).then(startOver, () => undefined);
        return ctx.ask(`Would you like to set key to "${formatDescriptor(ctx.discord, key)}" in "${formatDescriptor(ctx.discord, channel)}"`,
            true, signal);
    }).then((yes) => {
        if (!yes) return undefined;
        asked.delete(channelId);
        ctx.store.apply(configure(ctx.discord, channelId, { k: hash }));
        return undefined;
    });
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
const asItIs = <A>(message: Message): Step<A, Message> => (tx) => Promise.resolve(give(tx, message));

/** A message as it is to be shown, with the one it replies to. */
const decryptAll = (ctx: Context, message: Message, brief = false): Step<unknown, Message> => (tx) => {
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
const awaitKey = (ctx: Context, message: Message): Promise<boolean> => {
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
const decryptWaiting = (ctx: Context, hash: string): void => {
    const messages = ctx.waiting.get(hash) ?? [];
    ctx.waiting.delete(hash);
    for (const message of messages)
        ctx.store.run((start) => start.then(decryptAll(ctx, message)))
            .then((ready) => { update(ctx, ready); shown(ctx, [ready]); return undefined; })
            .catch((err) => ctx.log("waiting message", err));
};

/** Shows a message again with what it says now. */
const update = (ctx: Context, message: Message): void => {
    if (ctx.signal.aborted) return;
    ctx.discord.dispatcher.dispatch({
        type: "MESSAGE_UPDATE",
        message,        // without an edit time it is merged, and not marked as edited
    });
};

// --- system messages -------------------------------------------------------------------

const systemMessage = (ctx: Context, message: Message): Message => {
    const parsed = parse(message);
    if (parsed?.kind !== "system") return message;
    const handled = handleSystem(ctx, message, parsed.text, (hash) => decryptWaiting(ctx, hash));
    if (handled === null) return message;
    const first = { ...message, content: handled.content, embeds: [] };
    whenShown(ctx, message.id, () => {
        handled.done.then((content) => content === null ? undefined : update(ctx, { ...first, content }))
            .catch((err) => { if (!ctx.signal.aborted) ctx.log("system message", err); });
    });
    handled.done.catch(() => undefined);
    return first;
};

// --- whole events --------------------------------------------------------------------------

const concerns = (message: Message): boolean =>
    parse(message) !== null
    || (message.referenced_message != null && parse(message.referenced_message)?.kind === "encrypted");

/**
 * Messages as they are to be shown, null for one deleted meanwhile. Keys are
 * waited for and texts decrypted all at the same time; system messages are
 * claimed first, in order.
 */
const showAll = (ctx: Context, messages: readonly Message[]): Promise<(Message | null)[]> => {
    const claimed = messages.map((m) => concerns(m) ? systemMessage(ctx, m) : m);
    return Promise.all(claimed.map((m) => awaitKey(ctx, m)))
        .then((deleted) => ctx.store.run((start) => start
            .then(fork<void, Message>(claimed.map((m) => concerns(m) ? decryptAll(ctx, m) : asItIs(m))))
            .then(look((_, ready) => ready.map((m, i) => deleted[i] ? null : pinged(ctx, m))))));
};

/** The user's own words to be pinged on. */
const pinged = (ctx: Context, message: Message): Message => {
    const { pingOn } = ctx.store.db;
    if (!pingOn || !pattern(pingOn).test(message.content ?? "")) return message;
    return { ...message, mentions: [ctx.discord.users.getCurrentUser()] };
};

export const pattern = (text: string): RegExp => {
    const full = /^\/(.*)\/([imsu]{0,4})$/.exec(text);
    return full ? new RegExp(full[1], full[2]) : new RegExp(text);
};

/** The event as it is to go on, or null to drop it; undefined if it is let through. */
type Handler = (ctx: Context, event: Event) => Promise<Event | null> | Event | null | undefined;

const list: Handler = (ctx, event) => {
    const messages = event.messages;
    if (!messages?.some((m) => concerns(m)) && !ctx.store.db.pingOn) return undefined;
    return showAll(ctx, messages ?? [])
        .then((ready) => ({ ...event, messages: ready.filter((m): m is Message => m !== null) }));
};

const pins: Handler = (ctx, event) => {
    const all = event.pins;
    if (!all?.some((pin) => concerns(pin.message))) return undefined;
    return showAll(ctx, all.map((pin) => pin.message)).then((ready) => ({
        ...event, pins: all.flatMap((pin, i) => ready[i] ? [{ ...pin, message: ready[i] }] : []),
    }));
};

const search: Handler = (ctx, event) => {
    const { data } = event;
    if (!data?.some((found) => found.messages.some((group) => group.some(concerns)))) return undefined;
    // Discord takes the first of each group, so none may go missing
    const keep = (group: Message[]) => showAll(ctx, group).then((ready) => ready.map((m, i) => m ?? group[i]));
    return Promise.all(data.map((found) => Promise.all(found.messages.map(keep))
        .then((messages) => ({ ...found, messages })))).then((ready) => ({ ...event, data: ready }));
};

const single: Handler = (ctx, event) => {
    const { message } = event;
    if (!message || (!concerns(message) && !ctx.store.db.pingOn)) return undefined;
    return showAll(ctx, [message]).then(([ready]) => ready && { ...event, message: ready });
};

export const handlers: Readonly<Record<string, Handler>> = {
    MESSAGE_CREATE: single,
    MESSAGE_UPDATE: (ctx, event) => event.message && isEmbedOnlyUpdate(event.message) ? null : single(ctx, event),
    LOAD_MESSAGES_SUCCESS: list,
    LOAD_MESSAGES_AROUND_SUCCESS: list,
    LOAD_PINNED_MESSAGES_SUCCESS: pins,
    LOAD_RECENT_MENTIONS_SUCCESS: list,
    LOCAL_MESSAGES_LOADED: list,
    SEARCH_MESSAGES_SUCCESS: search,
    MOD_VIEW_SEARCH_MESSAGES_SUCCESS: search,
    SMART_SEARCH_FETCH_SUCCESS: list,
    MESSAGE_DELETE: (ctx, event) => { if (event.id) ctx.bus.fire("deleted", event.id); return undefined; },
    MESSAGE_DELETE_BULK: (ctx, event) => { for (const id of event.ids ?? []) ctx.bus.fire("deleted", id); return undefined; },
    CHANNEL_SELECT: (ctx, event) => {
        if (event.channelId == null) return undefined;
        const { channelId, guildId = null } = event;
        ctx.store.apply((s) => ({
            db: s.db.channels[channelId]
                ? { ...s.db, channels: put(s.db.channels, channelId, { ...s.db.channels[channelId], l: Date.now() }) } : s.db,
            session: { ...s.session, channelId, guildId },
        }), true);
        ctx.bus.fire("selected", channelId);
        return undefined;
    },
};

/** The messages an event brings, however it brings them. */
const carried = (event: Event): Message[] => [
    ...(event.message ? [event.message] : []),
    ...event.messages ?? [],
    ...(event.pins ?? []).map((pin) => pin.message),
    ...(event.data ?? []).flatMap((found) => found.messages.flat()),
];

export const hookReceive = (gate: Gate, api: { readonly Patcher: Patching }): void => {
    api.Patcher.instead(gate.discord.dispatcher, "dispatch", (self, args, original) => {
        const event: Event = args[0];
        const pass = (e: Event | null) => e === null ? undefined : original.apply(self, [e, ...args.slice(1)]);
        const handler = Object.hasOwn(handlers, event?.type) ? handlers[event.type] : undefined;
        if (handler === undefined) return pass(event);
        const handle = (ctx: Context | null) => {
            if (ctx === null || ctx.signal.aborted) return pass(event);
            const result = handler(ctx, event);
            if (result === undefined) return pass(event);
            // what cannot be decrypted is shown as it came
            return Promise.resolve(result).catch((err) => { gate.log(event.type, err); return event; })
                .then((e) => Promise.resolve(pass(e)).finally(() => {
                    shown(ctx, e === null ? [] : carried(e));
                    for (const m of carried(event)) ctx.followUps.delete(m.id);     // of those dropped
                }));
        };
        try {
            if (gate.ctx === null)
                for (const m of carried(event)) if (parse(m)?.kind === "encrypted") gate.held.add(m.id);
            return gate.waiting && carried(event).some(concerns) ? gate.ready.then(handle) : handle(gate.ctx);
        } catch (err) {
            gate.log(event.type, err);
            return pass(event);
        }
    });
};
