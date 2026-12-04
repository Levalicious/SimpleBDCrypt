/** What is done about a message that is not sent. */
import { SEND, type Packet, type Upload } from "../discord";
import type { Gate } from "../gate";

export const DRAFT = 0;

/** Says why something was not sent, and leaves it at that. */
export const refuse = (gate: Gate, err: unknown): void => {
    gate.log("not sent", err);
    gate.toast("Not sent: " + (err instanceof Error ? err.message : String(err)));
};
export const LOCKED = new Error("unlock the database first");

// Discord draws a message before it is sent. Told that it failed, it says so.
export const drawnAsFailed = (gate: Gate, packet: Packet): void => {
    const { channelId, nonce } = packet.message ?? {};
    if (packet.type === SEND && channelId && nonce)
        gate.discord.dispatcher.dispatch({ type: "MESSAGE_SEND_FAILED", channelId, messageId: nonce });
};

/** Puts back what the message box was emptied of: text, files and reply. */
export const putBack = (gate: Gate, channelId: string, text: string, options: any, uploads: Upload[]): void => {
    const { dispatcher, messages, channels } = gate.discord;
    // after Discord is done emptying it
    setTimeout(() => {
        if (text) dispatcher.dispatch({ type: "DRAFT_SAVE", channelId, draft: text, draftType: DRAFT });
        if (uploads.length) dispatcher.dispatch({ type: "UPLOAD_ATTACHMENT_SET_UPLOADS", channelId, uploads, draftType: DRAFT });
        const to = options?.messageReference;
        const message = to && messages.getMessage(to.channel_id, to.message_id);
        const channel = to && channels.getChannel(to.channel_id);
        if (message && channel) dispatcher.dispatch({
            type: "CREATE_PENDING_REPLY", message: message, channel, showMentionToggle: true,
            shouldMention: options.allowedMentions?.replied_user !== false,
        });
    }, 0);
};
