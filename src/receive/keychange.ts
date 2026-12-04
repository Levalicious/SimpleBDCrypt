/** Messages under another key than their channel's, and the offer to change to it. */
import { scope, type Context } from "../context";
import { configure } from "../channels";
import { formatDescriptor, type Message } from "../discord";
import {
    CONVERSATION, PERSONAL, after, changed, inSession, put,
    type Apply, type KeyWatcher, type State, type Step,
} from "../state";

const IGNORE_AGE = 7 * 24 * 60 * 60 * 1000;
const DIFFERENT_KEY_TRIGGER = 10;

const timeOf = (message: Message): number => new Date(message.timestamp ?? 0).getTime();

/** How a message's key compares with its channel's. */
export const compareKeys = (state: State, hash: string, channelId: string) => {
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
export const watchKey = <A>(ctx: Context, message: Message, hash: string): Step<A, A> => (tx) => {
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
