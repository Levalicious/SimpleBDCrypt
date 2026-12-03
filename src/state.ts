/**
 * All of the plugin's state, and the only way to change it.
 *
 * State is immutable. A chain works on a snapshot and carries what it wants to
 * do along with its value (a Tx):
 *
 *   changes  pure State -> State functions, applied to the snapshot at once so
 *            later steps see them, and to the live state at commit
 *   effects  things outside the state (sending a message, redrawing), run only
 *            after the changes are in
 *
 * A chain that rejects has changed nothing: dropping its Tx is the rollback.
 * A change whose assumptions no longer hold at commit throws Conflict, and the
 * whole chain runs again on a new snapshot.
 *
 * Steps read nothing but the Tx they are handed, so independent ones can run at
 * the same time (fork) and their changes join in the order they were given.
 */

import { BLACKLIST } from "./blacklist";

export type KeyType = 1 | 2 | 3;
export const GROUP = 1, CONVERSATION = 2, PERSONAL = 3;
export const KEY_TYPE_NAMES = { 1: "GROUP", 2: "CONVERSATION", 3: "PERSONAL" } as const;

// The stored shapes are SimpleDiscordCrypt's, so its backups load unchanged.

export interface KeyEntry {
    readonly t: KeyType;
    /** descriptor */
    readonly d: string;
    /** registered */
    readonly r: number;
    /** last seen */
    readonly l: number;
    /** hidden */
    readonly h: number | boolean;
    /** the key, base64; encrypted with the database key if there is one */
    readonly k: string;
}

export interface ChannelConfig {
    /** key hash */
    readonly k: string;
    /** encrypt */
    readonly e: number;
    /** last seen */
    readonly l: number;
    /** descriptor */
    readonly d?: string;
    /** time of the newest system message acted on */
    readonly s?: number;
    /** waiting for a system message */
    readonly w?: number;
}

export interface KeyRotator {
    readonly interval: number;
    readonly start: number;
    readonly seed: string;
}

type Table<T> = Readonly<Record<string, T>>;

export interface Db {
    readonly isEncrypted: boolean;
    readonly keys: Table<KeyEntry>;
    readonly channels: Table<ChannelConfig>;
    readonly autoKeyExchange: string;
    readonly personalKeyHash: string;
    readonly dhPrivateKey: string;
    readonly dhPublicKey: string;
    readonly dhPrivateKeyFallback?: boolean;
    readonly dbPasswordSalt?: number;
    readonly dbKeySalt?: number;
    readonly dbPasswordHash?: string;
    readonly trustedKeys?: Table<number>;
    readonly keyRotators?: Table<KeyRotator>;
    readonly pingOn?: string;
    readonly isSecondary?: boolean;
}

export interface KeyWatcher {
    readonly different: number;
    readonly sameKeyTime: number;
}

export interface Session {
    /** decrypts the keys in the database */
    readonly dbKey: CryptoKey | null;
    readonly channelId: string | null;
    readonly guildId: string | null;
    /** users whose key exchange was accepted */
    readonly whitelist: Table<true>;
    /** exchanges and requests under way, by id */
    readonly ongoing: Table<true>;
    readonly watchers: Table<KeyWatcher>;
    /** servers known to ban for encryption: 1 never encrypts */
    readonly blacklist: Table<1 | 2>;
}

export interface State {
    readonly db: Db;
    readonly session: Session;
}

export const newSession = (dbKey: CryptoKey | null): Session => ({
    dbKey, channelId: null, guildId: null, whitelist: {}, ongoing: {}, watchers: {},
    blacklist: BLACKLIST,
});

export class Conflict extends Error {}

export type Apply = (state: State) => State;
export interface Change {
    readonly apply: Apply;
    /** may wait for the next regular save */
    readonly lazy: boolean;
}
export interface Effect {
    readonly run: () => unknown;
    /** what to take back if run() fails */
    readonly undo?: Apply;
}

export interface Tx<T> {
    readonly state: State;
    readonly value: T;
    readonly changes: readonly Change[];
    readonly effects: readonly Effect[];
}
/** One link of a chain: `.then(step)`. */
export type Step<A, B> = (tx: Tx<A>) => Promise<Tx<B>>;

// --- steps -----------------------------------------------------------------

export const pure = <T>(state: State, value: T): Tx<T> =>
    ({ state, value, changes: [], effects: [] });

/** The Tx with another value. */
export const give = <T>(tx: Tx<unknown>, value: T): Tx<T> => ({ ...tx, value });

/** A step that only computes. */
export const look = <A, B>(f: (state: State, value: A) => B | Promise<B>): Step<A, B> =>
    (tx) => Promise.resolve(f(tx.state, tx.value)).then((value) => give(tx, value));

/** The Tx with a change added. */
export const changed = <T>(tx: Tx<T>, apply: Apply, lazy = false): Tx<T> =>
    ({ ...tx, state: apply(tx.state), changes: [...tx.changes, { apply, lazy }] });

/** The Tx with an effect added. */
export const after = <T>(tx: Tx<T>, run: () => unknown, undo?: Apply): Tx<T> =>
    ({ ...tx, effects: [...tx.effects, { run, undo }] });

/** A step that changes the state. The value goes on. */
export const change = <A>(f: (value: A) => Apply, lazy = false): Step<A, A> =>
    (tx) => Promise.resolve(changed(tx, f(tx.value), lazy));

/** A step that adds an effect. The value goes on. */
export const effect = <A>(run: (value: A) => unknown): Step<A, A> =>
    (tx) => Promise.resolve(after(tx, () => run(tx.value)));

/** The step that ends a chain nobody needs the value of. */
export const forget: Step<unknown, void> = (tx) => Promise.resolve(give(tx, undefined));

/**
 * The steps at the same time, all from the same Tx. Their changes are joined in
 * the order the steps are listed, whichever finishes first.
 */
export const fork = <A, B>(steps: readonly Step<A, B>[]): Step<A, B[]> => (tx) =>
    Promise.all(steps.map((step) => step({ ...tx, changes: [], effects: [] })))
        .then((done) => {
            const changes = done.flatMap((d) => d.changes);
            return {
                state: changes.reduce((s, c) => c.apply(s), tx.state),
                value: done.map((d) => d.value),
                changes: [...tx.changes, ...changes],
                effects: [...tx.effects, ...done.flatMap((d) => d.effects)],
            };
        });

// --- pure helpers for changes ------------------------------------------------

export const inDb = (f: (db: Db) => Db): Apply => (s) => {
    const db = f(s.db);
    return db === s.db ? s : { ...s, db };
};
export const inSession = (f: (session: Session) => Session): Apply =>
    (s) => ({ ...s, session: f(s.session) });

export const put = <T>(table: Table<T> | undefined, key: string, value: T): Table<T> =>
    ({ ...table, [key]: value });
export const drop = <T>(table: Table<T> | undefined, key: string): Table<T> => {
    const { [key]: _, ...rest } = table ?? {};
    return rest;
};

/** Fails the commit unless the database is locked with the same key as `seen`. */
export const sameLock = (seen: State): Apply => (s) => {
    if (s.session.dbKey !== seen.session.dbKey || s.db.isEncrypted !== seen.db.isEncrypted)
        throw new Conflict("the database key changed");
    return s;
};

export const both = (...applies: Apply[]): Apply =>
    (s) => applies.reduce((acc, apply) => apply(acc), s);

// --- the store -----------------------------------------------------------------

const RETRIES = 8;
const SAVE_SOON = 10, SAVE_LAZY = 10000;

export class Store {
    private timer: ReturnType<typeof setTimeout> | null = null;
    private due = Infinity;
    /** what was written last; nothing yet of a new one */
    private saved: Db | null;
    private watchers = new Set<(now: State, before: State) => void>();

    constructor(private current: State, private save: (db: Db) => void, fresh: boolean) {
        this.saved = fresh ? null : current.db;
        if (fresh) this.schedule(SAVE_SOON);
    }

    get state(): State { return this.current; }
    get db(): Db { return this.current.db; }
    get session(): Session { return this.current.session; }

    /** Called after every commit that changed something. Returns how to stop. */
    watch(f: (now: State, before: State) => void): () => void {
        this.watchers.add(f);
        return () => { this.watchers.delete(f); };
    }

    /** Runs a chain from a snapshot and commits what it ends with. */
    run<T>(chain: (start: Promise<Tx<void>>) => Promise<Tx<T>>, tries = RETRIES): Promise<T> {
        const start = pure<void>(this.current, undefined);
        return chain(Promise.resolve(start))
            .then((tx) => { this.commit(tx.changes); return tx; })
            .then(
                (tx) => this.perform(tx.effects).then(() => tx.value),
                (err) => err instanceof Conflict && tries > 0
                    ? this.run(chain, tries - 1)
                    : Promise.reject(err),
            );
    }

    /** One change on its own, now. */
    apply(apply: Apply, lazy = false): void {
        this.commit([{ apply, lazy }]);
    }

    private commit(changes: readonly Change[]): void {
        const before = this.current;
        // if any of them throws, nothing has happened yet
        const now = changes.reduce((s, c) => c.apply(s), before);
        if (now === before) return;
        this.current = now;
        if (now.db !== before.db)
            this.schedule(changes.every((c) => c.lazy) ? SAVE_LAZY : SAVE_SOON);
        for (const f of Array.from(this.watchers)) f(now, before);
    }

    /** In order; one that fails takes itself back and stops the rest. */
    private perform(effects: readonly Effect[]): Promise<void> {
        return effects.reduce(
            (done, e) => done.then(() => Promise.resolve(e.run()).then(
                () => undefined,
                (err) => { if (e.undo) this.apply(e.undo); throw err; })),
            Promise.resolve());
    }

    private schedule(delay: number): void {
        const due = Date.now() + delay;
        if (this.timer !== null && due >= this.due) return;
        if (this.timer !== null) clearTimeout(this.timer);
        this.due = due;
        this.timer = setTimeout(() => { this.timer = null; this.flush(); }, delay);
    }

    /** Writes the database if it is not written yet. Failing, tries again later. */
    flush(): void {
        const db = this.current.db;
        if (db === this.saved) return;
        try {
            this.save(db);
            this.saved = db;
        } catch (err) {
            this.schedule(SAVE_LAZY);
            throw err;
        }
    }

    close(): void {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        this.watchers.clear();
        this.flush();
    }
}
