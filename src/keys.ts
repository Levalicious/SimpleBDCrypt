import crypt from "./crypt";
import { util, type Bytes, type ByteSource } from "./util";
import {
    Conflict, GROUP, PERSONAL, both, change, changed, drop, forget, give, inDb, put, sameLock,
    type Apply, type Db, type KeyEntry, type KeyRotator, type KeyType, type State, type Step,
} from "./state";

const CACHE = 200;

// A key's hash is the hash of the key itself, so what is cached under one never
// goes stale. Whether the database still holds it is always asked first.
const imported = new Map<string, Promise<CryptoKey>>();

/** What the database keeps of some bytes: encrypted, if it is. */
export const lock = (state: State, bytes: ByteSource): Promise<string> =>
    (state.db.isEncrypted ? crypt.aes.encrypt(dbKey(state), bytes) : Promise.resolve(bytes))
        .then(util.BytesToBase64);

/** The bytes again. */
export const unlock = (state: State, stored: string): Promise<ByteSource> => {
    const bytes = util.Base64ToBytes(stored);
    return state.db.isEncrypted ? crypt.aes.decrypt(dbKey(state), bytes) : Promise.resolve(bytes);
};

const dbKey = (state: State): CryptoKey => {
    if (state.session.dbKey === null) throw new Error("the database is locked");
    return state.session.dbKey;
};

export const keyBytes = (state: State, hash: string): Promise<ByteSource | null> => {
    const entry = state.db.keys[hash];
    return entry ? unlock(state, entry.k) : Promise.resolve(null);
};

export const key = (state: State, hash: string): Promise<CryptoKey | null> => {
    if (!state.db.keys[hash]) return Promise.resolve(null);
    const known = imported.get(hash);
    if (known) {
        imported.delete(hash);              // last in the map: used most recently
        imported.set(hash, known);
        return known;
    }
    const importing = keyBytes(state, hash).then((bytes) => crypt.aes.importKey(bytes!));
    imported.set(hash, importing);
    importing.catch(() => imported.delete(hash));
    if (imported.size > CACHE) imported.delete(imported.keys().next().value!);
    return importing;
};

export const forgetImported = (): void => imported.clear();

export const seen = (hash: string, now: number): Apply => inDb((db) => {
    const entry = db.keys[hash];
    return entry && entry.l < now ? { ...db, keys: put(db.keys, hash, { ...entry, l: now }) } : db;
});

/** Adds a key, giving its hash. One that is there already is left as it is. */
export const saveKey = <A>(bytes: ByteSource, t: KeyType, d: string, hidden: boolean | number = false): Step<A, string> =>
    (tx) => Promise.all([crypt.hash.sha512_128(bytes), lock(tx.state, bytes)])
        .then(([digest, k]) => {
            const hash = util.BytesToBase64(digest);
            const now = Date.now();
            return give(changed(tx, both(sameLock(tx.state),
                addKey(hash, { t, d, r: now, l: now, h: hidden || t > 1 ? 1 : 0, k }))), hash);
        });

const addKey = (hash: string, entry: KeyEntry): Apply => inDb((db) =>
    db.keys[hash] ? db : { ...db, keys: put(db.keys, hash, entry) });

const rename = (db: Db, hash: string, d: string): Db =>
    ({ ...db, keys: put(db.keys, hash, { ...db.keys[hash], d }) });

const replaceInChannels = (db: Db, from: string | undefined, to: string): Db => ({
    ...db,
    channels: Object.fromEntries(Object.entries(db.channels)
        .map(([id, c]) => [id, c.k === from ? { ...c, k: to } : c])),
});

const OLD_PERSONAL = "Old personal key";

/** A new personal key, taking the old one's place in every channel. */
export const newPersonalKey = <A>(): Step<A, string> => (tx) => {
    const old: string | undefined = tx.state.db.personalKeyHash;
    return saveKey<A>(crypt.aes.getRandomBytes(32), PERSONAL, "#Your personal key#")(tx)
        .then(change((hash) => becomePersonal(old, hash)));
};

const becomePersonal = (old: string | undefined, hash: string): Apply => inDb((db) => {
    if (db.personalKeyHash !== old) throw new Conflict("the personal key changed");
    const renamed = old && db.keys[old] ? rename(db, old, OLD_PERSONAL) : db;
    return { ...replaceInChannels(renamed, old, hash), personalKeyHash: hash };
});

export const describeKey = (hash: string, descriptor: string): Apply => inDb((db) => db.keys[hash]
    ? { ...db, keys: put(db.keys, hash, { ...db.keys[hash], d: descriptor.replace(/[`\r\n]/g, "").slice(0, 250) }) }
    : db);

export const hideKey = (hash: string, hidden: boolean): Apply => inDb((db) => db.keys[hash]
    ? { ...db, keys: put(db.keys, hash, { ...db.keys[hash], h: hidden }) } : db);

const without = <T>(table: Readonly<Record<string, T>> | undefined, name: string) => {
    const rest = drop(table, name);
    return Object.keys(rest).length ? rest : undefined;
};

/** Deletes a key; its channels go to the personal key. That one is replaced instead. */
export const deleteKey = (hash: string): Step<void, void> => (tx) =>
    hash === tx.state.db.personalKeyHash
        ? newPersonalKey<void>()(tx).then(forget)
        : change<void>(() => dropKey(hash))(tx);

const dropKey = (hash: string): Apply => inDb((db) => {
    if (hash === db.personalKeyHash) throw new Conflict("it became the personal key");
    return {
        ...replaceInChannels(db, hash, db.personalKeyHash),
        keys: drop(db.keys, hash),
        trustedKeys: without(db.trustedKeys, hash),
        keyRotators: without(db.keyRotators, hash),
    };
});

export const trusts = (db: Db, hash: string): boolean => !!db.trustedKeys?.[hash];

export const toggleTrusted = (hash: string): Apply => inDb((db) => {
    const entry = db.keys[hash];
    if (!entry || entry.t === PERSONAL) return db;
    return {
        ...db, trustedKeys: trusts(db, hash) ? without(db.trustedKeys, hash) : put(db.trustedKeys, hash, 1),
    };
});

// --- the key-exchange key pair -----------------------------------------------

export const newDhKeys = <A>(): Step<A, void> => (tx) =>
    crypt.dh.generateKeys()
        .then(({ privateKey, publicKey }) => Promise.all([
            lockPrivate(tx.state, privateKey),
            crypt.dh.exportPublicKey(publicKey).then(util.BytesToBase64),
        ]))
        .then(([locked, dhPublicKey]) => changed(tx, both(sameLock(tx.state),
            inDb((db) => ({ ...db, ...locked, dhPublicKey })))))
        .then(forget);

/** What the database keeps of the private key. */
const lockPrivate = (state: State, own: CryptoKey): Promise<Pick<Db, "dhPrivateKey" | "dhPrivateKeyFallback">> =>
    exportPrivate(own).then(({ bytes, fallback }) => lock(state, bytes)
        .then((dhPrivateKey) => ({ dhPrivateKey, dhPrivateKeyFallback: fallback || undefined })));

/** Not every system exports it the usual way. */
const exportPrivate = (own: CryptoKey): Promise<{ bytes: ByteSource; fallback: boolean }> =>
    crypt.dh.exportPrivateKey(own).then(
        (bytes) => ({ bytes, fallback: false }),
        () => crypt.dh.exportPrivateKeyFallback(own).then((bytes) => ({ bytes, fallback: true })));

export const dhPrivateKey = (state: State): Promise<CryptoKey> =>
    unlock(state, state.db.dhPrivateKey).then(state.db.dhPrivateKeyFallback
        ? crypt.dh.importPrivateKeyFallback : crypt.dh.importPrivateKey);

/** The secret shared with the holder of a public key. */
export const sharedSecret = (state: State, remotePublic: Bytes): Promise<ArrayBuffer> =>
    Promise.all([dhPrivateKey(state), crypt.dh.importPublicKey(remotePublic)])
        .then(([own, remote]) => crypt.dh.getSecret(own, remote));

// --- rotation ------------------------------------------------------------------

/** How long until a rotator is next due. */
export const untilRotation = ({ start, interval }: KeyRotator, now: number): number =>
    start > now ? start - now : Math.ceil((1 - (((now - start) / interval) % 1)) * interval);

/** Replaces a key with the next of its rotation, giving the new one's hash. */
export const rotateKey = (hash: string, now: number): Step<void, string | null> => (tx) => {
    const rotator = tx.state.db.keyRotators?.[hash];
    if (!rotator) return Promise.resolve(give(tx, null));
    const old = tx.state.db.keys[hash];
    if (!old) return Promise.resolve(give(changed(tx, dropRotator(hash)), null));
    const count = Math.floor((now - rotator.start) / rotator.interval);
    return nextInRotation(tx.state, rotator, count)
        .then((bytes) => saveKey<void>(bytes, GROUP, numbered(old.d, count), old.h)(tx))
        .then(change((next) => rotated(hash, rotator, next)));
};

/** The same for everyone who has the same seed and key pair. */
const nextInRotation = (state: State, rotator: KeyRotator, count: number): Promise<ArrayBuffer> => {
    const seed = util.Base64ToBytes(rotator.seed);
    const view = new DataView(seed.buffer);
    view.setUint32(0, view.getUint32(0, true) ^ count, true);
    return unlock(state, state.db.dhPrivateKey)
        .then((secret) => crypt.hash.sha512_256(util.ConcatBuffers(seed, secret)));
};

/** A name with this number, in place of the one it may have. */
const numbered = (name: string, count: number): string =>
    `${/^(.*?)(?: +\d+)?$/.exec(name)?.[1] ?? name} ${count}`;

const dropRotator = (hash: string): Apply =>
    inDb((db) => ({ ...db, keyRotators: without(db.keyRotators, hash) }));

const rotated = (hash: string, rotator: KeyRotator, next: string): Apply => inDb((db) => {
    if (db.keyRotators?.[hash] !== rotator || !db.keys[hash])
        throw new Conflict("the rotation changed");
    return {
        ...replaceInChannels(rename(db, hash, "Rotated " + db.keys[hash].d), hash, next),
        keyRotators: put(drop(db.keyRotators, hash), next, rotator),
    };
});
