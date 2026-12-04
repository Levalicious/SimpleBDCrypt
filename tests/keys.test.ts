/** What is kept of keys and of the database, also when two things happen at once. */
import { Store, type Step, type Tx } from "../src/state";
import { create, open, read, replaceWith, write, changePassword } from "../src/db";
import { configure } from "../src/channels";
import { deleteKey, keyBytes, newDhKeys, newPersonalKey, rotateKey, saveKey, seen, sharedSecret, toggleTrusted, untilRotation } from "../src/keys";
import crypt from "../src/crypt";
import { util } from "../src/util";
import { checks, ok } from "./lib/check";
import { usePage } from "./lib/page";

const DAY = 86400000;
const key32 = () => crypt.aes.getRandomBytes(32);
const discord: any = { channels: { getChannel: () => undefined } };
const open_ = async (password = "") => new Store(await create(password), () => {}, false);
const same = (x: any, y: any) => Buffer.from(x).equals(Buffer.from(y));

/** The step, and `f` just before it is committed the first time. Gives how often it ran. */
const meddling = async (store: Store, step: Step<any, any>, f: () => unknown) => {
    let runs = 0;
    const value = await store.run((start) => start.then(step).then(async (tx: Tx<any>) => { if (runs++ === 0) await f(); return tx; }));
    return { runs, value };
};

usePage();
checks(async () => {
    // --- saving ----------------------------------------------------------------
    {
        const s = await open_(), bytes = key32();
        const h = await s.run((t) => t.then(saveKey(bytes, 1, "first")));
        await s.run((t) => t.then(saveKey(bytes, 2, "second")));
        ok("a key that is there is left as it is", s.db.keys[h].d === "first" && s.db.keys[h].t === 1, s.db.keys[h]);
        ok("a group key is not hidden", s.db.keys[h].h === 0);
        const dm = await s.run((t) => t.then(saveKey(key32(), 2, "DM"))), theirs = await s.run((t) => t.then(saveKey(key32(), 3, "P")));
        ok("the others are", s.db.keys[dm].h === 1 && s.db.keys[theirs].h === 1);
        const l = s.db.keys[h].l;
        s.apply(seen(h, l - 1000)); ok("seen: never earlier than before", s.db.keys[h].l === l);
        s.apply(seen(h, l + 1000)); ok("...but later", s.db.keys[h].l === l + 1000);
    }
    {
        const s = await open_(), bytes = key32();
        const { runs, value } = await meddling(s, saveKey(bytes, 1, "k"), () => s.run((t) => t.then(changePassword("pw"))));
        ok("a password set while a key is saved: saved again under it", runs === 2 && same(await keyBytes(s.state, value), bytes), runs);
    }

    // --- the personal key -----------------------------------------------------------
    {
        const s = await open_(), old = s.db.personalKeyHash;
        const other = await s.run((t) => t.then(saveKey(key32(), 1, "g")));
        s.apply(configure(discord, "a", {})); s.apply(configure(discord, "b", { k: other }));
        const now = await s.run((t) => t.then(newPersonalKey()));
        ok("a new personal key", s.db.personalKeyHash === now && now !== old && s.db.keys[now].t === 3);
        ok("...takes the old one's channels, and no others", s.db.channels.a.k === now && s.db.channels.b.k === other);
        ok("...the old one is kept, by another name", s.db.keys[old].d === "Old personal key");
    }
    {
        const s = await open_();
        s.apply(configure(discord, "a", {}));
        const { runs } = await meddling(s, newPersonalKey(), () => s.run((t) => t.then(newPersonalKey())));
        ok("two at once: the second starts over", runs === 2 && s.db.channels.a.k === s.db.personalKeyHash, runs);
    }

    // --- deleting ---------------------------------------------------------------------
    {
        const s = await open_(), h = await s.run((t) => t.then(saveKey(key32(), 1, "g")));
        s.apply(configure(discord, "a", { k: h })); s.apply(toggleTrusted(h));
        s.apply((x) => ({ ...x, db: { ...x.db, keyRotators: { [h]: { interval: DAY, start: 1, seed: h } } } }));
        await s.run((t) => t.then(deleteKey(h)));
        ok("a deleted key leaves nothing", !s.db.keys[h] && !s.db.trustedKeys && !s.db.keyRotators, s.db);
        ok("...its channels go to the personal key", s.db.channels.a.k === s.db.personalKeyHash);
        const old = s.db.personalKeyHash;
        await s.run((t) => t.then(deleteKey(old)));
        ok("the personal key is replaced instead", s.db.personalKeyHash !== old && s.db.keys[s.db.personalKeyHash]);
    }
    {
        const s = await open_(), h = await s.run((t) => t.then(saveKey(key32(), 3, "g")));
        const { runs } = await meddling(s, deleteKey(h), () => s.apply((x) => ({ ...x, db: { ...x.db, personalKeyHash: h } })));
        ok("one that becomes the personal key meanwhile is replaced", runs === 2 && s.db.personalKeyHash !== h && s.db.keys[s.db.personalKeyHash], runs);
    }

    // --- the exchange key pair ------------------------------------------------------------
    for (const fallback of [false, true]) {
        const real = crypt.dh.exportPrivateKey;
        if (fallback) crypt.dh.exportPrivateKey = () => Promise.reject(new Error("not here"));
        const s = await open_("pw");
        crypt.dh.exportPrivateKey = real;
        const pair = await crypt.dh.generateKeys();
        const mine = await sharedSecret(s.state, new Uint8Array(await crypt.dh.exportPublicKey(pair.publicKey)));
        const theirs = await crypt.dh.getSecret(pair.privateKey, await crypt.dh.importPublicKey(util.Base64ToBytes(s.db.dhPublicKey)));
        const T = fallback ? ", exported the other way" : "";
        ok("the key pair agrees with another" + T, same(mine, theirs));
        ok("...and says how it is kept" + T, s.db.dhPrivateKeyFallback === (fallback || undefined));
    }

    // --- rotation ----------------------------------------------------------------------------
    const rotating = async (name: string, hidden: number) => {
        const s = await open_(), h = await s.run((t) => t.then(saveKey(key32(), 1, name, hidden)));
        const rotator = { interval: DAY, start: Date.now() - 2.5 * DAY, seed: h };
        s.apply((x) => ({ ...x, db: { ...x.db, keyRotators: { [h]: rotator } } }));
        s.apply(configure(discord, "a", { k: h }));
        return { s, h, rotator };
    };
    for (const hidden of [0, 1]) {
        const { s, h, rotator } = await rotating("R 1", hidden), now = Date.now();
        const next = (await s.run((t) => t.then(rotateKey(h, now))))!;
        ok("a rotated key counts on", s.db.keys[next].d === "R 2" && s.db.keys[h].d === "Rotated R 1", s.db.keys[next]);
        ok("...and is as hidden as before", s.db.keys[next].h === hidden);
        ok("...has the channels", s.db.channels.a.k === next);
        ok("...and alone rotates on", Object.keys(s.db.keyRotators!).join() === next && s.db.keyRotators![next] === rotator, s.db.keyRotators);
    }
    {
        const { s, h } = await rotating("R", 0), keys = Object.keys(s.db.keys).length;
        const { runs, value } = await meddling(s, rotateKey(h, Date.now()), () => s.apply((x) => ({ ...x, db: { ...x.db, keyRotators: undefined } })));
        ok("rotation stopped meanwhile: no new key", runs === 2 && value === null && Object.keys(s.db.keys).length === keys, [runs, value]);
        ok("...and none without a rotator", await s.run((t) => t.then(rotateKey(h, Date.now()))) === null);
    }
    {
        const { s, rotator } = await rotating("R", 0);
        s.apply((x) => ({ ...x, db: { ...x.db, keyRotators: { gone: rotator } } }));
        ok("the rotator of a key that is gone goes too", await s.run((t) => t.then(rotateKey("gone", Date.now()))) === null && s.db.keyRotators === undefined, s.db.keyRotators);
    }
    ok("due: at the start, then every interval", untilRotation({ start: 50, interval: 100, seed: "" }, 10) === 40 && untilRotation({ start: 0, interval: 100, seed: "" }, 130) === 70);

    // --- the whole database ----------------------------------------------------------------------
    {
        const s = await open_("one"), pub = s.db.dhPublicKey;
        const { runs } = await meddling(s, changePassword("two"), () => s.run((t) => t.then(newDhKeys())));
        const again = await open(s.db, "two");
        ok("a key pair made during a password change: all over again", runs === 2 && s.db.dhPublicKey !== pub, runs);
        ok("...and it opens with the new password", again && await sharedSecret(again, util.Base64ToBytes(s.db.dhPublicKey)).then(() => true, () => false));
    }
    {
        const s = await open_();
        s.apply((x) => ({ ...x, session: { ...x.session, channelId: "c", guildId: "g", blacklist: { x: 1 }, whitelist: { u: true } } }));
        const next = await create("");
        await s.run((t) => t.then(replaceWith(next)));
        ok("another database in this one's place", s.db === next.db);
        ok("...the place in Discord stays", s.session.channelId === "c" && s.session.guildId === "g" && s.session.blacklist.x === 1);
        ok("...who was let in does not", Object.keys(s.session.whitelist).length === 0);
    }
    {
        const { db } = await create(""), file = async (d: any) => new Uint8Array(await write(d, true) as any).buffer;
        ok("a backup is second if it is wanted so", (await read(await file(db), true)).isSecondary === true);
        ok("...and first if it is not", !("isSecondary" in await read(await file({ ...db, isSecondary: true }), false)));
        ok("something else is not a database", await read(await file({ a: 1 }), false).then(() => false, () => true));
    }
});
