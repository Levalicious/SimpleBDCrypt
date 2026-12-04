/** Messages with what the plugin reads in them, so that it is read only once. */
import type { Message } from "../discord";
import { parse, type Parsed } from "../message";

/** Good for one event: Discord may hand on the same message with another text. */
export interface Read {
    readonly message: Message;
    readonly parsed: Parsed | null;
    /** the message it replies to */
    readonly reply: Read | null;
}

export const read = (message: Message): Read => ({
    message, parsed: parse(message),
    reply: message.referenced_message ? read(message.referenced_message) : null,
});

/** Whether the plugin has anything to do with it. */
export const concerns = ({ parsed, reply }: Read): boolean =>
    parsed !== null || reply?.parsed?.kind === "encrypted";
