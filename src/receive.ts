import { scope, sleep, type Context } from "./context";
import type { Gate } from "./gate";
import { configure } from "./channels";
import { can, formatDescriptor, guildRoles, type Embed, type Event, type Message } from "./discord";
import { handleSystem, obtainKey } from "./exchange";
import { loadAll, loadEmbed, openAttachment, type Load } from "./files";
import { key as keyOf, seen } from "./keys";
import { embedLinks } from "./links";
import { INVALID, UNKNOWN_KEY, decode, isEmbedOnlyUpdate, parse, type Parsed } from "./message";
import {
    CONVERSATION, PERSONAL, after, changed, fork, give, inSession, put,
    type KeyWatcher, type State, type Step, type Tx,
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

/** Counts messages under another key, and asks to change to it after enough. */
const watchKey = <T>(ctx: Context, tx: Tx<T>, message: Message, hash: string): Tx<T> => {
    const { channel_id: channelId } = message;
    const { entry, config, own, personal, different } = compareKeys(tx.state, hash, channelId);
    const time = timeOf(message);
    if (time <= Date.now() - IGNORE_AGE) return tx;
    const counts = different && !personal && config !== undefined;
    const step = (w: KeyWatcher | undefined): KeyWatcher => {
        if (counts) {
            if (!w) return { different: 1, sameKeyTime: 0 };
            return time > w.sameKeyTime ? { ...w, different: w.different + 1 } : w;
        }
        if (!w) return { different: 0, sameKeyTime: time };
        return w.sameKeyTime < time ? { different: 0, sameKeyTime: time } : w;
    };
    const next = changed(tx, inSession((s) => ({ ...s, watchers: put(s.watchers, channelId, step(s.watchers[channelId])) })), true);
    if (!counts || own?.t === CONVERSATION || tx.state.db.keyRotators?.[config.k]) return next;
    return after(next, () => {
        // counted once everything that came together is in
        const now = ctx.store.session.watchers[channelId]?.different ?? 0;
        if (now < DIFFERENT_KEY_TRIGGER || asked.has(channelId)) return;
        asked.add(channelId);
        offerKey(ctx, message, hash, entry.d, config.d ?? "")
            .catch((err) => { if (!ctx.signal.aborted) ctx.log("changing the key", err); });
    });
};
const asked = new Set<string>();
export const forgetAsked = (): void => asked.clear();

const offerKey = (ctx: Context, message: Message, hash: string, key: string, channel: string): Promise<void> =>
    scope(ctx.signal, (signal, cancel) => {
        const { channel_id: channelId } = message;
        ctx.bus.next("deleted", message.id, signal).then(() => {
            ctx.store.apply(inSession((s) => ({ ...s, watchers: put(s.watchers, channelId, { ...s.watchers[channelId], different: 0 }) })), true);
            asked.delete(channelId);
            cancel();
        }, () => undefined);
        return ctx.ask(`Would you like to set key to "${formatDescriptor(ctx.discord, key)}" in "${formatDescriptor(ctx.discord, channel)}"`,
            true, signal);
    }).then((yes) => {
        if (!yes) return;
        asked.delete(message.channel_id);
        ctx.store.apply(configure(ctx.discord, message.channel_id, { k: hash }));
    });

/** The key has not come: the message says so, and is decrypted when it does. */
const withoutKey = (ctx: Context, tx: Tx<unknown>, message: Message, hash: string): Tx<Message> =>
    give(after(tx, () => whenShown(ctx, message.id, () => {
        const list = ctx.waiting.get(hash) ?? [];
        ctx.waiting.set(hash, [...list.filter((m) => m.id !== message.id), message]);
        if (ctx.store.db.keys[hash]) decryptWaiting(ctx, hash);     // it came meanwhile
    })), { ...message, content: UNKNOWN_KEY, embeds: [], attachments: [] });

const decrypt = (ctx: Context, message: Message, parsed: Encrypted, brief: boolean): Step<unknown, Message> => (tx) => {
    const { hash, body } = parsed;
    ctx.encrypted.add(message.id);
    const noted = (t: Tx<unknown>) => changed(watchKey(ctx, t, message, hash), seen(hash, Date.now()), true);
    return keyOf(tx.state, hash).then((key) => {
        if (key === null) return withoutKey(ctx, tx, message, hash);
        return decode(key, body).then((text): Tx<Message> | Promise<Tx<Message>> => {
            const { entry, different } = compareKeys(tx.state, hash, message.channel_id);
            const name = formatDescriptor(ctx.discord, entry.d).replace(/ /g, "_").replace(/\W/g, "");
            const mark = different ? `<:ENC_${name}:611264394747183115>` : ENC;
            const linked = text === "" ? [] : embedLinks(text);
            const base: Message = {
                ...message, ...(text === "" ? {} : mentions(ctx, message, text)),
                content: text === "" ? mark + SMALL : mark + text,
                embeds: linked.map((l) => l.embed),
            };
            const files = brief ? [] : message.attachments ?? [];
            return Promise.all(files.map((f) => openAttachment(ctx, key, hash, message, f))).then((opened) => {
                const embeds: Embed[] = [...base.embeds!, ...opened.flatMap((o) => o.embed ?? [])];
                const attachments = opened.flatMap((o) => o.attachment ?? []);
                const loads: Load[] = [
                    ...linked.flatMap((l) => l.load ? [loadEmbed(l.embed, l.load)] : []),
                    ...opened.flatMap((o) => o.load ?? []),
                ];
                const complete: Message = { ...base, embeds, ...(!brief && { attachments }) };
                const result = give(noted(tx), complete);
                return loads.length === 0 ? result : after(result, () => whenShown(ctx, message.id, () => {
                    loadAll(ctx, { embeds, attachments }, loads, (now) => update(ctx, { ...complete, embeds: [...now.embeds], ...(!brief && { attachments: [...now.attachments] }) }))
                        .catch(() => undefined);
                }));
            });
        }, () => give(noted(tx), { ...message, content: INVALID, embeds: [], attachments: [] }));
    });
};

/** A message as it is to be shown, with the one it replies to. */
const decryptAll = (ctx: Context, message: Message, brief = false): Step<unknown, Message> => (tx) => {
    const parsed = parse(message);
    const reply = message.referenced_message;
    const own: Step<unknown, Message> = parsed?.kind === "encrypted"
        ? decrypt(ctx, message, parsed, brief) : (t) => give(t, message);
    if (!reply || parse(reply)?.kind !== "encrypted") return own(tx);
    return Promise.resolve(fork([own, decryptAll(ctx, reply, true)])(tx))
        .then((both) => give(both, { ...both.value[0], referenced_message: both.value[1] }));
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
            .then((message) => { update(ctx, message); shown(ctx, [message]); })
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
        handled.done.then((content) => { if (content !== null) update(ctx, { ...first, content }); })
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
            .then(fork(claimed.map((m) => concerns(m) ? decryptAll(ctx, m) : (tx: Tx<void>) => give(tx, m))))
            .then((tx) => give(tx, tx.value.map((m, i) => deleted[i] ? null : pinged(ctx, m))))));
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
    const messages = event.messages as Message[] | undefined;
    if (!messages?.some((m) => concerns(m)) && !ctx.store.db.pingOn) return undefined;
    return showAll(ctx, messages ?? [])
        .then((shown) => ({ ...event, messages: shown.filter((m): m is Message => m !== null) }));
};

interface Pin { message: Message }
const pins: Handler = (ctx, event) => {
    const all = event.pins as Pin[] | undefined;
    if (!all?.some((pin) => concerns(pin.message))) return undefined;
    return showAll(ctx, all.map((pin) => pin.message)).then((shown) => ({
        ...event, pins: all.flatMap((pin, i) => shown[i] ? [{ ...pin, message: shown[i] }] : []),
    }));
};

interface Found { messages: Message[][] }
const search: Handler = (ctx, event) => {
    const data = event.data as Found[] | undefined;
    if (!data?.some((found) => found.messages.some((group) => group.some(concerns)))) return undefined;
    // Discord takes the first of each group, so none may go missing
    const keep = (group: Message[]) => showAll(ctx, group).then((shown) => shown.map((m, i) => m ?? group[i]));
    return Promise.all(data.map((found) => Promise.all(found.messages.map(keep))
        .then((messages) => ({ ...found, messages })))).then((shown) => ({ ...event, data: shown }));
};

const single: Handler = (ctx, event) => {
    const { message } = event;
    if (!message || (!concerns(message) && !ctx.store.db.pingOn)) return undefined;
    return showAll(ctx, [message]).then(([shown]) => shown && { ...event, message: shown });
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
    ...(Array.isArray(event.messages) ? event.messages.flat() as Message[] : []),
    ...((event.pins as Pin[] | undefined) ?? []).map((pin) => pin.message),
    ...((event.data as Found[] | undefined) ?? []).flatMap((found) => found.messages?.flat() ?? []),
];

export const hookReceive = (gate: Gate, api: BetterDiscord.BdApi): void => {
    (api.Patcher as any).instead(gate.discord.dispatcher, "dispatch", (self: unknown, args: any[], original: Function) => {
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
