/** The ways a text leaves Discord. */
import type { Gate } from "../gate";
import { EDIT, type Packet, type Patching, type Upload } from "../discord";
import { encryptPacket, markRegex, plan, uncovered } from "./plan";
import { LOCKED, drawnAsFailed, putBack, refuse } from "./refuse";

const threadsRegex = /\/channels\/(\d+)\/threads\b/;

/** Texts and edits, which go through a queue. */
export const hookQueue = (patch: Patching, gate: Gate): void => {
    patch.instead(gate.discord.queue, "enqueue", (self, args, original) => {
        const packet: Packet = args[0];
        const send = (p: Packet) => original.apply(self, [p, ...args.slice(1)]);
        const channelId = packet?.message?.channelId;
        if (!channelId) return send(packet);
        const { ctx } = gate;
        const content = packet.message!.content;
        const fail = (err: unknown) => { refuse(gate, err); drawnAsFailed(gate, packet); };
        const edited = packet.type === EDIT ? packet.message!.messageId ?? "" : undefined;
        if (ctx === null)
            return gate.shut(channelId) || edited !== undefined && (gate.held.has(edited) || markRegex.test(content ?? ""))
                ? fail(LOCKED) : send(packet);
        if (ctx.own.has(packet)) return send(packet);
        const p = plan(ctx, channelId, typeof content === "string" ? content : "", edited);
        if (p.kind === "as it is") return send(packet);
        return (typeof content === "string" ? encryptPacket(ctx, packet, channelId, p)
            : Promise.reject(new Error("there is no text in it"))).then(send, fail);
    });
};

/** What does not go through the queue, or carries more than its text. */
export const hookMessages = (patch: Patching, gate: Gate): void => {
    patch.instead(gate.discord.actions, "_sendMessage", (self, args, original) => {
        const [channelId, message, options] = args;
        const text: string = typeof message?.content === "string" ? message.content : "";
        const { ctx } = gate;
        const p = ctx && plan(ctx, channelId, text);
        const why = ctx === null
            ? (gate.shut(channelId) ? LOCKED.message : null)
            : p?.kind === "encrypt" ? uncovered(p, options) : null;
        if (why === null) return original.apply(self, args);
        refuse(gate, new Error(why));
        putBack(gate, channelId, text, options,
            (options?.attachmentsToUpload ?? []).filter((u: Upload) => p?.kind === "encrypt" && u.ENCRYPTED_HASH === p.hash));
        return Promise.resolve();
    });
};

/** A forum post's first message is sent with the post, past all of that. */
export const hookForumPosts = (patch: Patching, gate: Gate, closed: (channelId: string) => boolean): void => {
    patch.instead(gate.discord.http, "post", (self, args, original) => {
        const { url, body } = args[0] ?? {};
        const forum = typeof url === "string" ? threadsRegex.exec(url)?.[1] : undefined;
        if (forum === undefined || body?.message === undefined || !closed(forum)) return original.apply(self, args);
        const err = new Error("forum posts cannot be encrypted");
        refuse(gate, err);
        return Promise.reject(err);
    });
};
