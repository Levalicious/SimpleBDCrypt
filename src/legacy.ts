import type { Db } from "./state";
import { isDb } from "./db";

const KEY = "SimpleDiscordCrypt";

/**
 * The database SimpleDiscordCrypt left in Discord's storage, or null. It is
 * only read. Discord hides its storage from scripts; a frame still has it.
 */
export const legacyDb = (): Db | null => {
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    document.body.appendChild(frame);
    try {
        const text = frame.contentWindow?.localStorage.getItem(KEY);
        const db: unknown = text == null ? null : JSON.parse(text);
        return isDb(db) ? db : null;
    } catch {
        return null;
    } finally {
        frame.remove();
    }
};
