import type { Context } from "./context";
import crypt from "./crypt";
import { DM, configure, currentKeyHash, deleteConfig, encrypts, guildOf, blacklisted } from "./channels";
import { changePassword, replaceWith, write } from "./db";
import { formatDescriptor } from "./discord";
import { shareKey, startExchange } from "./exchange";
import { saveAs } from "./files";
import { deleteKey, describeKey, hideKey, saveKey, toggleTrusted, trusts } from "./keys";
import { CONVERSATION, GROUP, changed, type KeyEntry, type State } from "./state";
import type { MenuModel } from "./ui/menubar";
import {
    channelManagerWindow, keyManagerWindow, newPasswordWindow, shareKeyWindow, visualizerWindow, type KeyRow,
} from "./ui/windows";

/** What the menu bar shows of the state, and the chains its buttons start. */
export const menuModel = (ctx: Context, newDatabase: () => Promise<State | null>): MenuModel => {
    const { store, discord } = ctx;
    const name = (descriptor: string): string => formatDescriptor(discord, descriptor);
    const channel = () => discord.channels.getChannel(store.session.channelId);
    const start = (what: string, chain: Promise<unknown>): void => {
        chain.catch((err) => {
            if (ctx.signal.aborted) return;
            ctx.log(what, err);
            ctx.toast(`${what} failed: ${err instanceof Error ? err.message : err}`);
        });
    };
    const bySeen = (): [string, KeyEntry][] => Object.entries(store.db.keys).toSorted(([, a], [, b]) => b.l - a.l);

    /** Leaving the key agreed on in a DM is asked about. */
    const setKey = (hash: string): Promise<void> => {
        const { channelId } = store.session;
        if (channelId === null) return Promise.resolve();
        const old = currentKeyHash(store.state);
        if (store.db.channels[channelId] && old === hash) return Promise.resolve();
        const allowed = store.db.channels[channelId] && store.db.keys[old]?.t === CONVERSATION
            ? ctx.ask("The plugin prevented you from switching key in a secured DM, hit cancel if you want to do it anyway",
                true, ctx.signal).then((stay) => !stay && !ctx.signal.aborted)
            : Promise.resolve(true);
        return allowed.then((yes) => {
            if (yes) store.apply(configure(discord, channelId, { k: hash }));
            return undefined;
        });
    };

    const row = ([hash, e]: [string, KeyEntry]) =>
        ({ hash, descriptor: name(e.d), lastseen: e.l });

    return {
        encrypting: () => store.session.channelId !== null && encrypts(store.state, discord, store.session.channelId),
        current: () => {
            const hash = currentKeyHash(store.state);
            return { descriptor: name(store.db.keys[hash]?.d ?? ""), trusted: trusts(store.db, hash) };
        },
        options: () => {
            const { db } = store;
            const current = currentKeyHash(store.state);
            const option = (hash: string) => ({ hash, descriptor: name(db.keys[hash].d), selected: hash === current });
            return [
                ...(db.keys[current]?.t === CONVERSATION ? [current] : []),
                db.personalKeyHash,
                ...bySeen().filter(([, e]) => e.t === GROUP && !e.h).map(([hash]) => hash),
            ].map(option);
        },
        isDm: () => channel()?.type === DM,
        toggle: () => {
            const { channelId } = store.session;
            if (channelId === null || blacklisted(store.state, guildOf(discord, channelId)) === 1) return;
            store.apply(configure(discord, channelId, { e: store.db.channels[channelId]?.e ? 0 : 1 }));
        },
        select: (hash) => start("Changing the key", setKey(hash)),
        exportDb: (plain) => start("Exporting", write(store.db, plain).then((bytes) =>
            saveAs(plain ? "SimpleDiscordCrypt.json" : "SimpleDiscordCrypt.dat", new Blob([bytes])))),
        newDb: () => start("The new database", newDatabase().then((state) =>
            state && store.run((tx) => tx.then(replaceWith(state))))),
        newPassword: () => start("Changing the password", newPasswordWindow(ctx.signal).then((password) =>
            password === null ? undefined : store.run((tx) => tx.then(changePassword(password))))),
        exchange: () => {
            const id = channel()?.recipients?.[0];
            if (id) start("Key exchange", startExchange(ctx, discord.users.getUser(id) ?? { id, username: id }));
        },
        groupKey: () => {
            const { channelId } = store.session;
            if (channelId === null) return;
            start("The new key", store.run((tx) => tx
                .then(saveKey(crypt.aes.getRandomBytes(32), GROUP, `Group <#${channelId}>`))).then(setKey));
        },
        keyManager: () => {
            const { db } = store;
            const rows: KeyRow[] = bySeen()
                .toSorted(([a], [b]) => Number(b === db.personalKeyHash) - Number(a === db.personalKeyHash))
                .map(([hash, e]) => ({
                    ...row([hash, e]), rawDescriptor: e.d, hidden: !!e.h, isGroup: e.t === GROUP,
                    trusted: trusts(db, hash), isProtected: hash === db.personalKeyHash,
                }));
            start("The key manager", keyManagerWindow(rows, {
                describe: (hash, descriptor) => {
                    store.apply(describeKey(hash, descriptor));
                    return name(store.db.keys[hash]?.d ?? descriptor);
                },
                hide: (hash, hidden) => store.apply(hideKey(hash, hidden)),
                remove: (hash) => start("Deleting the key", store.run((tx) => tx.then(deleteKey(hash)))),
            }, ctx.signal));
        },
        channelManager: () => start("The channel manager", channelManagerWindow(
            Object.entries(store.db.channels).toSorted(([, a], [, b]) => b.l - a.l)
                .map(([id, c]) => ({ id, descriptor: name(c.d ?? `<#${id}>`), lastseen: c.l })),
            (id) => store.apply(deleteConfig(id)), ctx.signal)),
        visualize: () => {
            const hash = currentKeyHash(store.state);
            start("The key visualizer", visualizerWindow(hash, ctx.signal).then((toggle) => toggle
                ? store.run((tx) => tx.then((t) => changed(t, toggleTrusted(hash)))) : undefined));
        },
        share: () => {
            const { db, session: { channelId } } = store;
            if (channelId === null) return;
            const rows = [
                row([db.personalKeyHash, db.keys[db.personalKeyHash]]),
                ...bySeen().filter(([, e]) => e.t === GROUP).map(row),
            ];
            start("Sharing keys", shareKeyWindow(rows, (hash) =>
                start("Sharing the key", shareKey(ctx, hash, channelId)), ctx.signal));
        },
    };
};
