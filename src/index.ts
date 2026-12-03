import { Bus, type Context } from "./context";
import { create, open, openPlain, read } from "./db";
import { findDiscord, type Discord } from "./discord";
import { catchLinks, releaseFiles } from "./files";
import { forgetImported, rotateKey, untilRotation } from "./keys";
import { menuModel } from "./menu";
import { forgetAsked, hookReceive } from "./receive";
import { hookSend } from "./send";
import { Store, type Db, type State } from "./state";
import { addCommands } from "./console";
import { Gate } from "./gate";
import { legacyDb } from "./legacy";
import { style } from "./ui/html";
import { MenuBar } from "./ui/menubar";
import { Popups, newDbWindow, pickFile, unlockWindow } from "./ui/windows";

const DB = "db";
/** the database a new one took the place of */
const PREVIOUS = "previousDb";
const MAX_TIMEOUT = 0x7fffffff;

export default class SimpleBDCrypt implements BetterDiscord.PluginInstance {
    api: BetterDiscord.BdApi;
    log: (...x: unknown[]) => void;
    private running: AbortController | null = null;

    constructor(private meta: BetterDiscord.Addon) {
        this.api = new BdApi(this.meta.name);
        this.log = (...x) => (this.api.Logger as any).log(...x);
    }

    start() {
        const running = new AbortController();
        this.running = running;
        const { signal } = running;
        (this.api.DOM as any).addStyle(style);
        try {
            const discord = findDiscord();
            const stored = ((this.api.Data as any).load(DB) as Db | undefined) ?? null;
            const found = stored ?? legacyDb();
            const gate = new Gate(discord, found, this.log, (text) => this.toast(text));
            signal.addEventListener("abort", () => gate.giveUp());
            // first of all, so nothing gets past them while the password is asked for
            hookSend(gate, this.api);
            hookReceive(gate, this.api);
            this.openDb(found, stored === null, signal)
                .then((opened) => opened === null || signal.aborted ? gate.giveUp()
                    : gate.open(this.run(discord, opened.state, opened.fresh, signal)))
                .catch((err) => { gate.giveUp(); this.failed(err, signal); });
        } catch (err) {
            this.failed(err, signal);
        }
    }

    stop() {
        this.running?.abort(new Error("the plugin was stopped"));
        this.running = null;
        (this.api.Patcher as any).unpatchAll();
        (this.api.DOM as any).removeStyle();
        releaseFiles();
        forgetImported();
        forgetAsked();
    }

    private failed(err: unknown, signal: AbortSignal): void {
        if (signal.aborted) return;
        this.log(err);
        this.toast("could not start: " + (err instanceof Error ? err.message : err));
    }

    private toast(text: string): void {
        this.api.UI.showToast(`${this.meta.name}: ${text}`, { type: "error" });
    }

    /** The database that was found, unlocked; or a new one, if that is chosen. */
    private openDb(found: Db | null, unsaved: boolean, signal: AbortSignal): Promise<{ state: State; fresh: boolean } | null> {
        return (found ? this.unlock(found, signal) : Promise.resolve("new" as const))
            .then((state) => state !== "new"
                ? state && { state, fresh: unsaved }
                : this.newDb(signal).then((made) => {
                    if (made && found) this.keepPrevious(found);
                    return made && { state: made, fresh: true };
                }));
    }

    private keepPrevious(db: Db): void { (this.api.Data as any).save(PREVIOUS, db); }

    /** Asks until the password is right, or something else is chosen. */
    private unlock(db: Db, signal: AbortSignal): Promise<State | "new" | null> {
        const plain = openPlain(db);
        if (plain) return Promise.resolve(plain);
        return unlockWindow(signal).then((chosen) =>
            chosen === "cancel" ? null : chosen === "new" ? "new"
                : open(db, chosen.password).then((state) => state ?? this.unlock(db, signal)));
    }

    /** A new or imported database. The one in use is not touched by this. */
    private newDb(signal: AbortSignal): Promise<State | null> {
        return newDbWindow(signal).then((chosen) => {
            if (chosen === "cancel") return null;
            if (chosen !== "import" && chosen !== "secondary") return create(chosen.password);
            return pickFile(".json,.dat").then((file): State | null | Promise<State | null> =>
                file === null ? this.newDb(signal)
                    : read(file, chosen === "secondary").then((db) => this.unlock(db, signal))
                        .then((state) => state === "new" ? this.newDb(signal) : state,
                            (err) => {
                                this.toast(err instanceof Error ? err.message : String(err));
                                return this.newDb(signal);
                            }));
        });
    }

    private run(discord: Discord, state: State, fresh: boolean, signal: AbortSignal): Context {
        const store = new Store({
            ...state,
            session: { ...state.session, channelId: discord.selected.getChannelId() ?? null },
        }, (db) => (this.api.Data as any).save(DB, db), fresh);
        const popups = new Popups();
        const ctx: Context = {
            store, discord, signal, bus: new Bus(), own: new WeakSet(), waiting: new Map(), encrypted: new Set(), followUps: new Map(),
            log: this.log, toast: (text) => this.toast(text),
            ask: (text, ontop, s) => popups.ask(text, ontop, s),
        };
        const bar = new MenuBar(menuModel(ctx, () => this.newDb(signal).then((made) => {
            if (made) this.keepPrevious(store.db);
            return made;
        })));
        let drawing = false;
        store.watch(() => {
            if (drawing) return;
            drawing = true;             // once for everything that changes together
            setTimeout(() => { drawing = false; if (!signal.aborted) bar.update(); }, 0);
        });
        signal.addEventListener("abort", () => {
            popups.close();
            bar.close();
            try { store.close(); } catch (err) { this.log("saving", err); }
        });
        catchLinks(signal);
        addCommands(ctx);
        clearFiles(ctx);
        rotate(ctx);
        this.log("started");
        return ctx;
    }
}

/** Keeps every rotating key's timer, as the rotators in the database change. */
const rotate = (ctx: Context): void => {
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const arm = (hash: string): void => {
        const rotator = ctx.store.db.keyRotators?.[hash];
        if (!rotator) return;
        const wait = untilRotation(rotator, Date.now());
        timers.set(hash, setTimeout(() => {
            timers.delete(hash);
            if (wait > MAX_TIMEOUT) return arm(hash);
            ctx.store.run((start) => start.then(rotateKey(hash, Date.now())))
                .catch((err) => ctx.log("rotating a key", err));
        }, Math.min(wait, MAX_TIMEOUT)));
    };
    const all = (): void => {
        timers.forEach((timer) => clearTimeout(timer));
        timers.clear();
        Object.keys(ctx.store.db.keyRotators ?? {}).forEach(arm);
    };
    ctx.store.watch((now, before) => { if (now.db.keyRotators !== before.db.keyRotators) all(); });
    ctx.signal.addEventListener("abort", () => timers.forEach((timer) => clearTimeout(timer)));
    all();
};

/**
 * Files waiting to be sent are encrypted, or not, for what their channel was
 * set to. When that changes, whatever changed it, they have to be added again.
 */
const clearFiles = (ctx: Context): void => {
    ctx.store.watch((now, before) => {
        if (now.db.channels === before.db.channels) return;
        for (const [channelId, c] of Object.entries(now.db.channels)) {
            const old = before.db.channels[channelId];
            if (old === c || (old?.e ?? 0) === c.e && (!c.e || old?.k === c.k)) continue;
            setTimeout(() => ctx.discord.dispatcher.dispatch(
                { type: "UPLOAD_ATTACHMENT_CLEAR_ALL_FILES", channelId, draftType: 0 }), 0);
        }
    });
};
