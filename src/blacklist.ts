import text from "./blacklist.txt";

/**
 * A list's servers: 1 never encrypts, 2 (an E after the id) does. One server a
 * line, its id first; what follows is for the reader.
 */
export const readBlacklist = (list: string): Record<string, 1 | 2> =>
    Object.fromEntries([...list.matchAll(/^\s*(\d{1,20})(E?)/gm)].map(([, id, e]) => [id, e === "E" ? 2 : 1] as const));

/** The list that was built in. */
export const BLACKLIST: Readonly<Record<string, 1 | 2>> = readBlacklist(text);
