import crypt from "./crypt";
import { util, type Bytes } from "./util";
import { scope, type Context } from "./context";
import { key as keyOf } from "./keys";
import type { Attachment, Embed, Message, Upload } from "./discord";

const NAME_LIMIT = 47;
const nameRegex = /^(.*?)((?:\.[^.]*)?)$/s;
const extensionRegex = /\.([^.]+)$/;
const INACTIVE_CHANNEL = 7 * 24 * 60 * 60 * 1000; //1 week
const DOWNLOADS = 1;

const mediaTypes: Record<string, "img" | "video"> = {
    png: "img", jpg: "img", jpeg: "img", gif: "img", webp: "img", jpe: "img", jfif: "img",
    webm: "video", mp4: "video", mov: "video",
};
const contentTypes: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", jpe: "image/jpeg", jfif: "image/jpeg",
    gif: "image/gif", webp: "image/webp", webm: "video/webm", mp4: "video/mp4", mov: "video/quicktime",
};
const extensionOf = (name: string): string => extensionRegex.exec(name)?.[1].toLowerCase() ?? "";
const IS_SPOILER = 1 << 3;
const BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

// --- sending ---------------------------------------------------------------------

export const encryptName = (key: CryptoKey, name: string): Promise<string> => {
    const [, stem, extension] = nameRegex.exec(name)!;
    const cut = util.StringToUtf8Bytes(stem.slice(0, Math.max(0, NAME_LIMIT - extension.length)) + extension);
    const short: Bytes = cut.byteLength > NAME_LIMIT ? util.StringToUtf8Bytes("file" + extension) : cut;
    // Discord trims this character from the ends of a name; another IV gives another name
    const attempt = (): Promise<string> => crypt.aes.encrypt(key, short)
        .then(util.BytesToBase64url)
        .then((encrypted) => /^_|_$/.test(encrypted) ? attempt() : encrypted);
    return attempt();
};

/** A file as it is to be uploaded. */
export const encryptUpload = (ctx: Context, upload: Upload): Promise<{ file: File; hash: string }> => {
    const { state } = ctx.store;
    const hash = state.db.channels[upload.channelId]?.k ?? state.db.personalKeyHash;
    const name = upload.spoiler && !upload.filename.startsWith("SPOILER_")
        ? "SPOILER_" + upload.filename : upload.filename;
    return keyOf(state, hash)
        .then((key) => key ?? Promise.reject(new Error("its key is missing")))
        .then((key) => Promise.all([
            encryptName(key, name),
            upload.item.file.arrayBuffer().then((bytes) => crypt.aes.encrypt(key, bytes)),
        ]))
        .then(([encrypted, bytes]) => ({ file: new File([bytes], encrypted), hash }));
};

// --- receiving -------------------------------------------------------------------

/** Takes turns; those of the open channel go first. */
class Lane {
    private busy = 0;
    private queue: { channelId: string; start: () => void }[] = [];

    constructor(private width: number) {}

    take<T>(ctx: Context, channelId: string, work: () => Promise<T>): Promise<T> {
        const turn = this.busy < this.width
            ? (this.busy++, Promise.resolve())
            : new Promise<void>((start) => this.queue.push({ channelId, start }));
        return turn.then(work).finally(() => {
            const open = this.queue.findIndex((q) => q.channelId === ctx.store.session.channelId);
            const [next] = this.queue.splice(Math.max(0, open), 1);
            if (next) next.start(); else this.busy--;
        });
    }
}

const lane = new Lane(DOWNLOADS);
const blobs = new Set<string>();
const keep = (url: string): string => { blobs.add(url); return url; };
/** Frees every decrypted file. */
export const releaseFiles = (): void => {
    blobs.forEach((url) => URL.revokeObjectURL(url));
    blobs.clear();
    links.clear();
};

const download = (url: string): Promise<ArrayBuffer> =>
    (BdApi.Net.fetch(url) as Promise<any>).then((response) => response.ok
        ? response.arrayBuffer() : Promise.reject(new Error("download failed: " + response.status)));

/** The same files by the names the old console commands had. */
export const decryptAndSave = (ctx: Context, name: string, hash: string, url: string): Promise<void> =>
    fetchFile(ctx, ctx.store.session.channelId ?? "", hash, url).then((bytes) => saveAs(name, new File([bytes], name)));

export const saveAs = (name: string, blob: Blob): void => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
};

/**
 * Encrypted files shown as links: how to save one. A middle click does that; a
 * left click too, unless it is a picture's, which Discord opens.
 */
interface Link { readonly save: () => void; readonly left: boolean }
const links = new Map<string, Link>();

/** Catches clicks on those links, until `signal`. */
export const catchLinks = (signal: AbortSignal): void => {
    const follow = (event: MouseEvent) => {
        const a = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
        const link = a && links.get(a.href);
        if (!link || event.button > 1 || (event.button === 0 && !link.left)) return;
        event.preventDefault();
        event.stopPropagation();
        link.save();
    };
    document.addEventListener("click", follow, { capture: true, signal });
    document.addEventListener("auxclick", follow, { capture: true, signal });
};

const fetchFile = (ctx: Context, channelId: string, hash: string, url: string): Promise<ArrayBuffer> =>
    lane.take(ctx, channelId, () => download(url))
        .then((bytes) => keyOf(ctx.store.state, hash)
            .then((key) => key ?? Promise.reject(new Error("its key is missing")))
            .then((key) => crypt.aes.decrypt(key, bytes)));

const loaded = <T extends HTMLImageElement | HTMLVideoElement>(media: T, event: string, url: string): Promise<T> =>
    new Promise((resolve, reject) => {
        media.addEventListener(event, () => resolve(media), { once: true });
        media.addEventListener("error", () => reject(new Error("cannot show it")), { once: true });
        media.src = url;
    });

const cover = (video: HTMLVideoElement): Promise<string> =>
    new Promise<void>((resolve) => {
        video.addEventListener("timeupdate", () => resolve(), { once: true });
        video.currentTime = 0;
    }).then(() => {
        const scale = Math.min(1, 800 / video.videoWidth, 600 / video.videoHeight);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        const picture = canvas.getContext("2d");
        if (picture === null) throw new Error("No canvas");
        picture.drawImage(video, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/webp", 0.6);
    });

/** A decrypted file the page can show. A middle click saves it. */
const address = (kind: "img" | "video", bytes: ArrayBuffer, name: string): string => {
    const file = new File([bytes], name, { type: contentTypes[extensionOf(name)] });
    const url = keep(URL.createObjectURL(file)) + "#" + encodeURIComponent(name);
    links.set(url, { save: () => saveAs(name, file), left: kind === "video" });
    return url;
};

const show = (kind: "img" | "video", bytes: ArrayBuffer, name: string): Promise<Embed> => {
    const url = address(kind, bytes, name);
    if (kind === "img")
        return loaded(new Image(), "load", url).then((img) => ({
            type: "image", url,
            thumbnail: { url, proxy_url: url, width: img.naturalWidth, height: img.naturalHeight },
        }));
    return loaded(document.createElement("video"), "loadeddata", url)
        .then((video) => cover(video).then((poster) => {
            const { videoWidth: width, videoHeight: height } = video;
            return {
                type: "video", title: "Download", url,
                thumbnail: { url: poster, width, height },
                video: { url, proxy_url: url, width, height },
            };
        }));
};

/** The same as an attachment that Discord hides until it is clicked. */
const hide = (kind: "img" | "video", bytes: ArrayBuffer, name: string, of: Attachment): Promise<Attachment> => {
    const url = address(kind, bytes, name);
    const size = kind === "img"
        ? loaded(new Image(), "load", url).then((i) => ({ width: i.naturalWidth, height: i.naturalHeight }))
        : loaded(document.createElement("video"), "loadeddata", url).then((v) => ({ width: v.videoWidth, height: v.videoHeight }));
    const { title: _, ...rest } = of;
    return size.then((dimensions) => ({
        ...rest, ...dimensions, filename: name, url, proxy_url: url, size: bytes.byteLength,
        content_type: contentTypes[extensionOf(name)], flags: (of.flags ?? 0) | IS_SPOILER,
    }));
};

const placeholder = (kind: "img" | "video"): Embed => kind === "video"
    ? { type: "image", title: "Loading...", thumbnail: { url: BLANK, width: 400, height: 300 } }
    : { type: "image", thumbnail: { url: BLANK, width: 1, height: 300 } };

/** What a message shows besides its text. */
export interface Shown { readonly embeds: readonly Embed[]; readonly attachments: readonly Attachment[] }
/** Something still to be loaded, and where it goes once it is. */
export type Load = (ctx: Context, signal: AbortSignal) => Promise<(shown: Shown) => Shown>;
const swap = <T>(list: readonly T[], old: T, next: T): T[] => list.map((x) => x === old ? next : x);
export const loadEmbed = (old: Embed, load: (ctx: Context, signal: AbortSignal) => Promise<Embed>): Load =>
    (ctx, signal) => load(ctx, signal).then((next) => (s) => ({ ...s, embeds: swap(s.embeds, old, next) }));

/** What becomes of one attachment: something to list, or to show, and what it turns into. */
export interface Opened { readonly attachment?: Attachment; readonly embed?: Embed; readonly load?: Load }

export const openAttachment = (ctx: Context, key: CryptoKey, hash: string, message: Message, attachment: Attachment): Promise<Opened> =>
    Promise.resolve().then(() => util.Base64urlToBytes(attachment.title ?? attachment.filename))
        .then((bytes) => crypt.aes.decryptString(key, bytes))
        .catch(() => Promise.resolve().then(() => util.Base64urlToBytes(attachment.filename))
            .then((bytes) => crypt.aes.decryptString(key, bytes)))
        .catch(() => "file")
        .then((name): Opened => {
            const kind = mediaTypes[extensionOf(name)];
            const get = (c: Context) => fetchFile(c, message.channel_id, hash, attachment.url);
            if (!kind) {
                links.set(new URL(attachment.url).href, { left: true, save: () => {
                    get(ctx).then((bytes) => saveAs(name, new File([bytes], name)))
                        .catch((err) => { ctx.log("file", err); ctx.toast("Could not decrypt the file"); });
                } });
                const { proxy_url: _p, title: _t, ...rest } = attachment;
                return { attachment: { ...rest, filename: name } };
            }
            const wanted = (c: Context, signal: AbortSignal) =>
                whenWanted(c, message.channel_id, signal).then(() => get(c));
            if (name.startsWith("SPOILER_"))
                return { load: (c, signal) => wanted(c, signal).then((bytes) => hide(kind, bytes, name, attachment))
                    .then((hidden) => (s) => ({ ...s, attachments: [...s.attachments, hidden] })) };
            const embed = placeholder(kind);
            return { embed, load: loadEmbed(embed, (c, signal) => wanted(c, signal).then((bytes) => show(kind, bytes, name))) };
        });

/** At once in a channel used lately; otherwise when it is opened. */
const whenWanted = (ctx: Context, channelId: string, signal: AbortSignal): Promise<void> =>
    channelId === ctx.store.session.channelId
        || (ctx.store.db.channels[channelId]?.l ?? 0) > Date.now() - INACTIVE_CHANNEL
        ? Promise.resolve() : ctx.bus.next("selected", channelId, signal);

/**
 * Loads what is to be shown of a message, all of it at the same time, and hands
 * on what it shows each time something is there. What fails stays as it is.
 */
export const loadAll = (ctx: Context, first: Shown, loads: readonly Load[], update: (shown: Shown) => void): Promise<void> => {
    let current = first;
    return scope(ctx.signal, (signal) => Promise.all(loads.map((load) =>
        load(ctx, signal).then(
            (change) => { current = change(current); update(current); },
            (err) => { if (!signal.aborted) ctx.log("file", err); }))).then(() => undefined));
};
