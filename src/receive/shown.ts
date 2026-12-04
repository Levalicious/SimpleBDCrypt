/** Showing messages, and what follows once they are shown. */
import type { Context } from "../context";
import type { Message } from "../discord";

/** Does `f` when Discord has the message: redrawn before, it would be covered. */
export const whenShown = (ctx: Context, id: string, f: () => void): void => {
    ctx.followUps.set(id, [...ctx.followUps.get(id) ?? [], f]);
};
export const shown = (ctx: Context, messages: readonly Message[]): void => {
    for (const m of messages) {
        if (m.referenced_message) shown(ctx, [m.referenced_message]);
        const list = ctx.followUps.get(m.id) ?? [];
        ctx.followUps.delete(m.id);
        list.forEach((f) => f());
    }
};

/** Shows a message again with what it says now. */
export const update = (ctx: Context, message: Message): void => {
    if (ctx.signal.aborted) return;
    ctx.discord.dispatcher.dispatch({
        type: "MESSAGE_UPDATE",
        message,        // without an edit time it is merged, and not marked as edited
    });
};
