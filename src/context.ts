import type { Discord, Packet, Message } from "./discord";
import type { Store } from "./state";

/** What every part of the running plugin is handed. */
export interface Context {
    readonly store: Store;
    readonly discord: Discord;
    readonly bus: Bus;
    /** aborted when the plugin stops */
    readonly signal: AbortSignal;
    readonly log: (...x: unknown[]) => void;
    readonly toast: (text: string) => void;
    /** asks in a popup; false if cancelled, or if `signal` is aborted first */
    readonly ask: (text: string, ontop: boolean, signal: AbortSignal) => Promise<boolean>;
    /** packets the plugin made itself, which are sent as they are */
    readonly own: WeakSet<Packet>;
    /** messages whose key has not arrived, by key hash */
    readonly waiting: Map<string, Message[]>;
    /** what is to follow once a message has been shown, by its id */
    readonly followUps: Map<string, (() => void)[]>;
    /** ids of the encrypted messages seen */
    readonly encrypted: Set<string>;
}

export type Topic = "keyShared" | "exchanged" | "deleted" | "selected";

/** Tells chains that something they wait for has happened. */
export class Bus {
    private target = new EventTarget();

    fire(topic: Topic, key: string): void {
        this.target.dispatchEvent(new Event(`${topic}:${key}`));
    }

    /** Resolves at the next fire(); rejects if `signal` is aborted before it. */
    next(topic: Topic, key: string, signal: AbortSignal): Promise<void> {
        return new Promise((resolve, reject) => {
            if (signal.aborted) return reject(signal.reason);
            const stop = new AbortController();
            this.target.addEventListener(`${topic}:${key}`, () => { stop.abort(); resolve(); },
                { signal: stop.signal });
            signal.addEventListener("abort", () => { stop.abort(); reject(signal.reason); },
                { signal: stop.signal });
        });
    }
}

/**
 * Runs `f` with a signal of its own, aborted once `f` settles or the outer one
 * is. Whatever `f` left waiting is cancelled that way.
 */
export const scope = <T>(outer: AbortSignal, f: (signal: AbortSignal, cancel: () => void) => Promise<T>): Promise<T> => {
    const own = new AbortController();
    const abort = () => own.abort(outer.reason);
    if (outer.aborted) abort();
    else outer.addEventListener("abort", abort, { signal: own.signal });
    return Promise.resolve().then(() => f(own.signal, () => own.abort(new Error("cancelled"))))
        .finally(() => own.abort(new Error("over")));
};

export const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
        const stop = () => { clearTimeout(timer); reject(signal.reason); };
        signal.addEventListener("abort", stop, { once: true });
    });
