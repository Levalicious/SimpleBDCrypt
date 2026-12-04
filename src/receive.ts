/** Puts the plugin between Discord and the events it gets. */
import type { Context } from "./context";
import type { Gate } from "./gate";
import type { Event, Message, Patching } from "./discord";
import { handleSystem } from "./exchange";
import { isEmbedOnlyUpdate, parse } from "./message";
import { asItIs, awaitKey, decryptAll, decryptWaiting } from "./receive/decrypt";
import { concerns, read, type Read } from "./receive/read";
import { shown, update, whenShown } from "./receive/shown";
import { fork, look, put } from "./state";

// --- system messages -------------------------------------------------------------------

/** What is to be shown of a system message, which is dealt with; any other as it is. */
const systemMessage = (ctx: Context, given: Read): Read => {
    const { message, parsed } = given;
    if (parsed?.kind !== "system") return given;
    const handled = handleSystem(ctx, message, parsed.text, (hash) => decryptWaiting(ctx, hash));
    if (handled === null) return given;
    const first = { ...message, content: handled.content, embeds: [] };
    whenShown(ctx, message.id, () => {
        handled.done.then((content) => content === null ? undefined : update(ctx, { ...first, content }))
            .catch((err) => { if (!ctx.signal.aborted) ctx.log("system message", err); });
    });
    handled.done.catch(() => undefined);
    return { ...given, message: first, parsed: null };
};

// --- whole events --------------------------------------------------------------------------

/**
 * Messages as they are to be shown, null for one deleted meanwhile. Keys are
 * waited for and texts decrypted all at the same time; system messages are
 * claimed first, in order.
 */
const showAll = (ctx: Context, messages: readonly Read[]): Promise<(Message | null)[]> => {
    const claimed = messages.map((m) => systemMessage(ctx, m));
    return Promise.all(claimed.map((m) => awaitKey(ctx, m)))
        .then((deleted) => ctx.store.run((start) => start
            .then(fork<void, Message>(claimed.map((m) => concerns(m) ? decryptAll(ctx, m) : asItIs(m.message))))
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
    const messages = (event.messages ?? []).map(read);
    if (!messages.some(concerns) && !ctx.store.db.pingOn) return undefined;
    return showAll(ctx, messages)
        .then((ready) => ({ ...event, messages: ready.filter((m): m is Message => m !== null) }));
};

const pins: Handler = (ctx, event) => {
    const all = event.pins ?? [];
    const messages = all.map((pin) => read(pin.message));
    if (!messages.some(concerns)) return undefined;
    return showAll(ctx, messages).then((ready) => ({
        ...event, pins: all.flatMap((pin, i) => ready[i] ? [{ ...pin, message: ready[i] }] : []),
    }));
};

const search: Handler = (ctx, event) => {
    const data = (event.data ?? []).map((found) => ({ found, groups: found.messages.map((group) => group.map(read)) }));
    if (!data.some(({ groups }) => groups.some((group) => group.some(concerns)))) return undefined;
    // Discord takes the first of each group, so none may go missing
    const keep = (group: Read[]) => showAll(ctx, group).then((ready) => ready.map((m, i) => m ?? group[i].message));
    return Promise.all(data.map(({ found, groups }) => Promise.all(groups.map(keep))
        .then((messages) => ({ ...found, messages })))).then((ready) => ({ ...event, data: ready }));
};

const single: Handler = (ctx, event) => {
    const message = event.message && read(event.message);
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

/** Hands an event on as its handler gives it, and then does what follows. */
const handled = (gate: Gate, ctx: Context, event: Event, result: ReturnType<Handler>, pass: (e: Event | null) => unknown): unknown =>
    // what cannot be decrypted is shown as it came
    Promise.resolve(result).catch((err) => { gate.log(event.type, err); return event; })
        .then((e = event) => Promise.resolve(pass(e)).finally(() => {
            shown(ctx, e === null ? [] : carried(e));
            for (const m of carried(event)) ctx.followUps.delete(m.id);     // of those dropped
        }));

/** Notes which messages were encrypted, for when there is no password yet. */
const hold = (gate: Gate, event: Event): void => {
    for (const m of carried(event)) if (parse(m)?.kind === "encrypted") gate.held.add(m.id);
};

export const hookReceive = (gate: Gate, api: { readonly Patcher: Patching }): void => {
    api.Patcher.instead(gate.discord.dispatcher, "dispatch", (self, args, original) => {
        const event: Event = args[0];
        const pass = (e: Event | null) => e === null ? undefined : original.apply(self, [e, ...args.slice(1)]);
        const handler = Object.hasOwn(handlers, event?.type) ? handlers[event.type] : undefined;
        if (handler === undefined) return pass(event);
        const handle = (ctx: Context | null) => {
            if (ctx === null || ctx.signal.aborted) return pass(event);
            const result = handler(ctx, event);
            return result === undefined ? pass(event) : handled(gate, ctx, event, result, pass);
        };
        try {
            if (gate.ctx === null) hold(gate, event);
            return gate.waiting && carried(event).map(read).some(concerns) ? gate.ready.then(handle) : handle(gate.ctx);
        } catch (err) {
            gate.log(event.type, err);
            return pass(event);
        }
    });
};
