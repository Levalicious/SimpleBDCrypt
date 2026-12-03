import type { Context } from "./context";
import type { Discord } from "./discord";
import { newSession, type Db } from "./state";
import { encrypts } from "./channels";

/**
 * Stands in front of the plugin from the moment it starts. Until the database
 * is unlocked, nothing leaves an encrypted channel and the plugin's messages
 * wait; what is in which channel is readable without the password.
 */
export class Gate {
    private opened: Context | null = null;
    private settle!: (ctx: Context | null) => void;
    /** the running plugin, or null if it was not unlocked */
    readonly ready: Promise<Context | null>;
    /** ids of encrypted messages that came before it was unlocked */
    readonly held = new Set<string>();
    private closed = false;

    constructor(
        readonly discord: Discord,
        private readonly locked: Db | null,
        readonly log: (...x: unknown[]) => void,
        readonly toast: (text: string) => void,
    ) {
        this.ready = new Promise((resolve) => { this.settle = resolve; });
    }

    get ctx(): Context | null { return this.opened; }
    /** whether there is still something to wait for */
    get waiting(): boolean { return this.opened === null && !this.closed; }

    open(ctx: Context): void { this.opened = ctx; this.settle(ctx); }
    /** It will not be unlocked: messages go on as they are, sending stays shut. */
    giveUp(): void { this.closed = true; this.settle(null); }

    /** Whether a channel is encrypted, going by the locked database. */
    shut(channelId: string): boolean {
        return this.locked !== null && encrypts({ db: this.locked, session: newSession(null) }, this.discord, channelId);
    }
}
