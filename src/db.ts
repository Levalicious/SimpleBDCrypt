import crypt from "./crypt";
import { pack } from "./pack";
import { util, type Bytes, type ByteSource } from "./util";
import { lock, newDhKeys, newPersonalKey, unlock, forgetImported } from "./keys";
import {
    Conflict, change, changed, forget, newSession, pure, type Apply, type Db, type State, type Step,
} from "./state";

/** Where a database's own key comes from. */
interface Lock {
    readonly dbPasswordSalt: number;
    readonly dbKeySalt: number;
    readonly dbPasswordHash: string;
}

const passwordHash = (password: string, salt: number | undefined): Promise<string> =>
    crypt.hash.sha512_128str(password + salt).then(util.BytesToBase64);

const passwordKey = (password: string, salt: number | undefined): Promise<CryptoKey> =>
    crypt.hash.sha512_256str(password + salt).then(crypt.aes.importKey);

const newLock = (password: string): Promise<[Lock | null, CryptoKey | null]> => {
    if (password === "") return Promise.resolve([null, null]);
    const [dbPasswordSalt, dbKeySalt] = crypt.aes.getRandomUints(2);
    return Promise.all([passwordHash(password, dbPasswordSalt), passwordKey(password, dbKeySalt)])
        .then(([dbPasswordHash, key]): [Lock, CryptoKey] =>
            [{ dbPasswordSalt, dbKeySalt, dbPasswordHash }, key]);
};

/** The state of a new database. Nothing exists of it until this resolves. */
export const create = (password: string): Promise<State> =>
    newLock(password)
        .then(([own, dbKey]) => pure<void>({
            db: {
                isEncrypted: own !== null, keys: {}, channels: {}, autoKeyExchange: "DM+friends",
                // made by the next two steps
                personalKeyHash: "", dhPrivateKey: "", dhPublicKey: "",
                ...own,
            },
            session: newSession(dbKey),
        }, undefined))
        .then(newPersonalKey())
        .then(newDhKeys())
        .then((tx) => tx.state);

/** The state of a database that needs no password, or null if it needs one. */
export const openPlain = (db: Db): State | null =>
    db.isEncrypted ? null : { db, session: newSession(null) };

/** The state of a locked database, or null if the password is wrong. */
export const open = (db: Db, password: string): Promise<State | null> =>
    passwordHash(password, db.dbPasswordSalt).then((hash) => hash === db.dbPasswordHash
        ? passwordKey(password, db.dbKeySalt).then((key) => ({ db, session: newSession(key) }))
        : null);

export const isDb = (x: any): x is Db =>
    x !== null && typeof x === "object" && x.keys !== null && typeof x.keys === "object"
    && x.channels !== null && typeof x.channels === "object"
    && typeof x.personalKeyHash === "string" && typeof x.dhPrivateKey === "string"
    && x.keys[x.personalKeyHash] !== undefined;

/** A database out of a backup file. */
export const read = (file: ArrayBuffer, secondary: boolean): Promise<Db> =>
    pack.TryDecompress(file)
        .then((bytes) => JSON.parse(util.Utf8BytesToString(bytes)))
        .then((db) => isDb(db) ? db : Promise.reject(new Error("not a SimpleDiscordCrypt database")))
        .then((db) => {
            const { isSecondary: _, ...rest } = db;
            return secondary ? { ...rest, isSecondary: true } : rest;
        });

/** A backup file of a database. */
export const write = (db: Db, plain: boolean): Promise<ByteSource> => {
    const bytes: Bytes = util.StringToUtf8Bytes(JSON.stringify(db));
    return plain ? Promise.resolve(bytes) : pack.TryCompress(bytes.buffer);
};

/** A database without what its lock was made of. */
const unlocked = (db: Db) => {
    const { dbPasswordSalt: _s, dbKeySalt: _k, dbPasswordHash: _h, ...rest } = db;
    return rest;
};

/**
 * Locks the database with another password, or with none if it is empty. Every
 * key is re-encrypted first; if a key is added meanwhile, all of it starts over.
 */
export const changePassword = (password: string): Step<void, void> => (tx) =>
    newLock(password)
        .then(([own, dbKey]) => relock(tx.state, own, dbKey))
        .then((relocked) => changed(tx, useRelocked(tx.state, relocked)))
        .then(forget);

/** A database's keys, encrypted for another lock. */
interface Relocked {
    readonly own: Lock | null;
    readonly dbKey: CryptoKey | null;
    /** by hash */
    readonly keys: Readonly<Record<string, string>>;
    readonly dhPrivateKey: string;
}

/** A database under another lock. Its keys are still under the old one. */
const withLock = (db: Db, own: Lock | null): Db => ({ ...unlocked(db), ...own, isEncrypted: own !== null });

const relock = (old: State, own: Lock | null, dbKey: CryptoKey | null): Promise<Relocked> => {
    const locked: State = { db: withLock(old.db, own), session: { ...old.session, dbKey } };
    const again = (stored: string): Promise<string> =>
        unlock(old, stored).then((bytes) => lock(locked, bytes));
    return Promise.all([
        Promise.all(Object.entries(old.db.keys).map(([hash, entry]) =>
            again(entry.k).then((k): [string, string] => [hash, k]))),
        again(old.db.dhPrivateKey),
    ]).then(([keys, dhPrivateKey]) => ({ own, dbKey, keys: Object.fromEntries(keys), dhPrivateKey }));
};

/** Whether two states have the same keys under the same lock. */
const sameKeys = (a: State, b: State): boolean =>
    a.session.dbKey === b.session.dbKey
    && a.db.dhPrivateKey === b.db.dhPrivateKey
    && Object.keys(a.db.keys).length === Object.keys(b.db.keys).length
    && Object.entries(a.db.keys).every(([hash, entry]) => entry.k === b.db.keys[hash]?.k);

const useRelocked = (old: State, { own, dbKey, keys, dhPrivateKey }: Relocked): Apply => (s) => {
    if (!sameKeys(s, old)) throw new Conflict("the keys changed");
    return {
        db: {
            ...withLock(s.db, own), dhPrivateKey,
            keys: Object.fromEntries(Object.entries(s.db.keys)
                .map(([hash, entry]) => [hash, { ...entry, k: keys[hash] }])),
        },
        session: { ...s.session, dbKey },
    };
};

/** Puts another database in this one's place. */
export const replaceWith = (next: State): Step<void, void> => (tx) => {
    forgetImported();
    return change<void>(() => ({ session: { channelId, guildId, blacklist } }) => ({
        db: next.db,
        session: { ...next.session, channelId, guildId, blacklist },
    }))(tx);
};
