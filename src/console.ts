import type { Context } from "./context";
import { currentKeyHash, deleteConfig } from "./channels";
import { formatDescriptor } from "./discord";
import { decryptAndSave } from "./files";
import { deleteKey } from "./keys";
import { pattern } from "./receive";
import { CONVERSATION, KEY_TYPE_NAMES, PERSONAL, inDb, put, drop } from "./state";

const DAY = 24 * 60 * 60 * 1000;

/** SimpleDiscordCrypt's console commands, by the names they had. */
const commands = (ctx: Context) => {
    const { store, discord, log } = ctx;
    const name = (d: string): string => formatDescriptor(discord, d);
    const failed = (err: unknown): void => { log(err); };
    return {
        SdcDownloadUrl: (filename: string, url: string): void => {
            const a = document.createElement("a");
            a.href = url;
            a.download = filename;
            a.style.display = "none";
            document.body.appendChild(a);
            a.click();
            a.remove();
        },
        SdcDecryptDl: (filename: string, hash: string, url: string): Promise<void> =>
            decryptAndSave(ctx, filename, hash, url),
        SdcClearKeys: (filter: (key: object) => boolean): Promise<void> =>
            Object.entries(store.db.keys)
                .filter(([, e]) => filter({
                    type: KEY_TYPE_NAMES[e.t], lastseen: e.l, descriptor: name(e.d), hidden: !!e.h, registered: e.r,
                }))
                .reduce((done, [hash]) => done.then(() => store.run((start) => start.then(deleteKey(hash)))),
                    Promise.resolve() as Promise<void>),
        SdcClearChannels: (filter: (channel: object) => boolean): void => {
            for (const [id, c] of Object.entries(store.db.channels))
                if (filter({ lastseen: c.l, descriptor: name(c.d ?? `<#${id}>`), encrypted: !!c.e }))
                    store.apply(deleteConfig(id));
        },
        SdcSetPingOn: (text?: string | RegExp | null): void => {
            const source = text ? text.toString() : undefined;
            if (source !== undefined) pattern(source);       // throws if it is none
            store.apply(inDb((db) => ({ ...db, pingOn: source })));
        },
        SdcSetKeyRotation: (days: number | string, start?: string): void => {
            const { channelId } = store.session;
            if (channelId === null || !store.db.channels[channelId])
                return failed("There is no key selected in this channel");
            const hash = currentKeyHash(store.state);
            const now = store.db.keyRotators?.[hash];
            const interval = Number(days) * DAY;
            if (!(interval > 0)) {
                if (!now) return failed("There is no key rotation on the current key");
                store.apply(inDb((db) => {
                    const rest = drop(db.keyRotators, hash);
                    return { ...db, keyRotators: Object.keys(rest).length ? rest : undefined };
                }));
                return log("Key rotation stopped");
            }
            const given = start == null ? undefined : Date.parse(start);
            if (given !== undefined && !given) return failed("Invalid start time");
            const type = store.db.keys[hash]?.t;
            if (!now && type === PERSONAL) return failed("You cannot add key rotation to your personal key");
            if (!now && type === CONVERSATION) return failed("You cannot use key rotation for key exchanges");
            const time = Date.now();
            const next = time - (time % interval) + interval;
            const first = given ?? (next < time + DAY ? next + interval : next);
            if (now && now.start < time)
                log("Please note that the numbering has been reset, you might want to change the key's name");
            store.apply(inDb((db) => ({
                ...db, keyRotators: put(db.keyRotators, hash, { interval, start: first, seed: now?.seed ?? hash }),
            })));
            if (store.db.dhPrivateKeyFallback)
                log("You are using the plugin in compatibility mode, make sure to remove all key rotation if you import the database into other devices");
            log("Key rotation will start on " + new Date(first));
        },
    };
};

/** There until the plugin stops. */
export const addCommands = (ctx: Context): void => {
    const own = commands(ctx);
    const target = window as unknown as Record<string, unknown>;
    Object.assign(target, own);
    ctx.signal.addEventListener("abort", () => {
        for (const [name, f] of Object.entries(own)) if (target[name] === f) delete target[name];
    });
};
