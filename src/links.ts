import type { Embed } from "./discord";

const BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const urlRegex = /(?:<https?:\/\/(?:[^\s/?.#]+\.)+(?:[^\s/?.#]+)\/[^\s<>'"]+>|https?:\/\/((?:[^\s/?.#]+\.)+(?:[^\s/?.#]+))\/([^\s<>'"]+))/g;
const starttimeRegex = /(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/;
const youtubeRegex = /[?&]v=([\w-]+).*?(&(?:t|start)=[\dhms]+)?/;
const youtuRegex = /^([\w-]+).*?(\?(?:t|start)=[\dhms]+)?/;
const imageRegex = /^[^?]*\.(?:png|jpe?g|gif|webp)(?:$|\?)/i;

/** An embed, and what it turns into once its size is known. */
export interface Linked { readonly embed: Embed; readonly load?: () => Promise<Embed> }
type Embedder = (url: string, path: string) => Linked | null;

const youtube = (match: RegExpExecArray | null): Linked | null => {
    if (match === null) return null;
    const [, id, query] = match;
    const given = query?.split("=")[1];
    const [, h, m, s] = starttimeRegex.exec(given ?? "") ?? [];
    const seconds = Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0);
    const start = given === undefined ? "" : "?start=" + (seconds || given);
    return {
        embed: {
            type: "video", url: `https://youtube.com/watch?v=${id}`,
            thumbnail: { url: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, width: 1280, height: 720 },
            video: { url: `https://youtube.com/embed/${id}${start}`, width: 1280, height: 720 },
        },
    };
};

const image: Embedder = (url, path) => !imageRegex.test(path) ? null : {
    embed: { type: "image", url, thumbnail: { url: BLANK, width: 1, height: 300 } },
    load: () => new Promise((resolve, reject) => {
        const img = new Image();
        img.addEventListener("load", () => resolve({ type: "image", url, thumbnail: { url, width: img.width, height: img.height } }), { once: true });
        img.addEventListener("error", () => reject(new Error("cannot show " + url)), { once: true });
        img.src = url;
    }),
};

const embedders: Readonly<Record<string, Embedder>> = {
    "www.youtube.com": (_, path) => youtube(youtubeRegex.exec(path)),
    "youtu.be": (_, path) => youtube(youtuRegex.exec(path)),
    "cdn.discordapp.com": image,
    "media.discordapp.net": image,
    "i.imgur.com": image,
};

/** Embeds for the links in a text, up to the first one in <>. */
export const embedLinks = (text: string): Linked[] => {
    const found: Linked[] = [];
    for (const [url, host, path] of text.matchAll(urlRegex)) {
        if (host === undefined) break;
        const embed = embedders[host]?.(url, path);
        if (embed) found.push(embed);
    }
    return found;
};
