import crypt from "./crypt";
import { util, type Bytes } from "./util";
import type { Message } from "./discord";

const NAME = "𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵";
const messageRegex = /^([⠀-⣿]{16,}) `(?:SimpleDiscordCrypt|𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵)`$/;
const systemRegex = /^```(?:\w*\n)?-----SYSTEM MESSAGE-----\n?```\s*(.*?)\s*```(?:\w*\n)?(?:𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵|SimpleDiscordCrypt)\n?```$/s;
const descriptionRegex = /^[⠀-⣿]{16,}$/;

export const UNKNOWN_KEY = "```fix\n-----ENCRYPTED MESSAGE WITH UNKNOWN KEY-----\n```";
export const INVALID = "```diff\n-⁣----ENCRYPTED MESSAGE WITH UNKNOWN FORMAT-----\n```"; //invisible separator after the first '-'

/** What the plugin has to do with a message. */
export type Parsed =
    | { readonly kind: "encrypted"; readonly hash: string; readonly body: ArrayBuffer }
    | { readonly kind: "system"; readonly text: string };

const encrypted = (payload: string): Parsed => {
    const bytes = util.PayloadDecode(payload).buffer;
    return { kind: "encrypted", hash: util.BytesToBase64(bytes.slice(0, 16)), body: bytes.slice(16) };
};

const ours = (footer: string | undefined): boolean => footer === "SimpleDiscordCrypt" || footer === NAME;

/** A single embed of the old plugin's, or undefined. */
const ownEmbed = (message: Message) => {
    const embed = message.embeds?.length === 1 ? message.embeds[0] : undefined;
    return embed && ours(embed.footer?.text) ? embed : undefined;
};

/** Nothing for a message that is not the plugin's. */
export const parse = (message: Message): Parsed | null => {
    const content = message.content ?? "";
    const plain = messageRegex.exec(content);
    if (plain) return encrypted(plain[1]);
    const system = systemRegex.exec(content);
    if (system) return { kind: "system", text: system[1] };
    const embed = ownEmbed(message);
    const text = embed?.description ?? "";
    if (embed?.author?.name === "-----ENCRYPTED MESSAGE-----")
        return descriptionRegex.test(text) ? encrypted(text) : null;
    if (embed?.author?.name === "-----SYSTEM MESSAGE-----") return { kind: "system", text };
    return null;
};

/** Discord filling in an embed of a message that is already decrypted. */
export const isEmbedOnlyUpdate = (message: Message): boolean =>
    message.content == null && ownEmbed(message) !== undefined;

/** The text of a message, encrypted. `hash` is the key's. */
export const encode = (key: CryptoKey, hash: string, text: string): Promise<string> =>
    (text === "" ? Promise.resolve(new Uint8Array(0)) : crypt.aes.encryptCompressString(key, text))
        .then((body) => util.PayloadEncode(util.ConcatBuffers(util.Base64ToBytes(hash), body))
            + ` \`${NAME}\``);

/** The text of an encrypted message. An empty body is an empty text. */
export const decode = (key: CryptoKey, body: ArrayBuffer): Promise<string> =>
    body.byteLength === 0 ? Promise.resolve("") : crypt.aes.decryptDecompressString(key, body);

/** A system message as it is sent. */
export const system = (text: string): string =>
    "```ml\n-----SYSTEM MESSAGE-----\n```" + text + `\n\`${NAME}\` \`\`\`yaml\n${NAME}\n\`\`\``;

/** One `*name*: \`value\`` of a system message. */
export const property = (name: string, text: string): string | null =>
    new RegExp(`\\*${name}\\*:\\s*\`(.*?)\``, "i").exec(text)?.[1] ?? null;

export const msg = {
    makeMessage: (keyBytes: Bytes, text: string): Promise<string> =>
        Promise.all([crypt.aes.importKey(keyBytes), crypt.hash.sha512_128(keyBytes)])
            .then(([key, hash]) => encode(key, util.BytesToBase64(hash), text)),

    readMessage: (keyBytes: Bytes, text: string): Promise<string | null> => {
        const match = messageRegex.exec(text);
        if (match === null) return Promise.resolve(null);
        const parsed = encrypted(match[1]);
        if (parsed.kind !== "encrypted") return Promise.resolve(null);
        return Promise.all([crypt.aes.importKey(keyBytes), crypt.hash.sha512_128(keyBytes)])
            .then(([key, hash]) => util.BytesToBase64(hash) === parsed.hash
                ? decode(key, parsed.body) : null);
    },
};
