/** The parts of Discord the plugin uses, with only the fields it uses. */

export interface User { id: string; username: string; discriminator?: string }
export interface Channel {
    id: string; type: number; name?: string; guild_id?: string | null; parent_id?: string | null;
    recipients?: string[];
    permissionOverwrites?: Record<string, { id: string; type: number; allow: bigint | string; deny: bigint | string }>;
}
export interface Role { id: string; permissions: bigint | string; mentionable?: boolean }
export interface Guild { id: string; name: string; ownerId?: string; roles?: Record<string, Role> }

export interface Attachment {
    filename: string; url: string; proxy_url?: string; size?: number;
    title?: string; content_type?: string; width?: number; height?: number;
    flags?: number;
}
export interface Embed {
    type?: string; url?: string; title?: string; description?: string;
    author?: { name?: string }; footer?: { text?: string };
    thumbnail?: { url: string; proxy_url?: string; width: number; height: number };
    video?: { url: string; proxy_url?: string; width: number; height: number };
}
export interface Message {
    id: string; channel_id: string; guild_id?: string | null;
    content?: string; author?: User; timestamp?: string; edited_timestamp?: string | null;
    embeds?: Embed[]; attachments?: Attachment[];
    mentions?: unknown[]; mention_everyone?: boolean; mention_roles?: string[];
    referenced_message?: Message | null;
}

export const SEND = 0, EDIT = 1;
export interface Packet {
    type: number;
    message?: { channelId: string; content?: string; nonce?: string; messageId?: string; [field: string]: unknown };
}
export interface SendResult { ok?: boolean; [field: string]: unknown }
export interface Queue { enqueue(packet: Packet, callback: (result: SendResult) => void): unknown }

export interface Pin { message: Message }
export interface Found { messages: Message[][] }
export interface Event {
    type: string;
    channelId?: string | null; guildId?: string | null;
    id?: string; ids?: string[];
    message?: Message;
    messages?: Message[];
    pins?: Pin[];
    data?: Found[];
    [field: string]: unknown;
}
export interface Dispatcher { dispatch(event: Event): unknown }

export interface Upload {
    id?: string; channelId: string; filename: string; spoiler?: boolean;
    item: { file: File; [field: string]: unknown };
    /** set by the plugin: what is uploaded in place of item.file, and its key */
    ENCRYPTED_FILE?: File;
    ENCRYPTED_HASH?: string;
    /** what Discord would tell about the file */
    mimeType?: string | null; description?: string | null; clip?: unknown;
    durationSecs?: number; waveform?: string; _originalMd5?: unknown;
    currentSize?: number; preCompressionSize?: number; allowOptimization?: boolean;
    buildOriginalMd5Headers?(): unknown;
    upload(...args: unknown[]): unknown;
    uploadFileToCloud(...args: unknown[]): unknown;
}

export interface Discord {
    queue: Queue;
    dispatcher: Dispatcher;
    users: { getUser(id: string): User | undefined; getCurrentUser(): User };
    channels: { getChannel(id: string | null): Channel | undefined; getDMFromUserId(id: string): string | undefined };
    guilds: { getGuild(id: string): Guild | undefined };
    selected: { getChannelId(): string | null };
    relationships: { isFriend(id: string): boolean };
    permissions: { can(permission: bigint, channel: Channel): boolean };
    privateChannels: { ensurePrivateChannel(userId: string): Promise<string> };
    cloudUpload: { prototype: Upload };
    cloudHelper: { getUploadPayload(upload: Upload): { filename?: string; file_size?: number } };
    uploader: { prototype: { uploadFiles(uploads: Upload[]): Promise<unknown> } };
    http: { post(request: { url?: unknown; body?: any }): Promise<unknown> };
    messages: { getMessage(channelId: string, id: string): unknown };
    actions: { _sendMessage(channelId: string, message: unknown, options: Record<string, unknown> | undefined): Promise<unknown> };
    /** Not every part of these is in every version of Discord. */
    can?: (question: { permission: bigint; user: User | string; context: unknown }) => boolean;
    members?: { getMember?(guildId: string, userId: string): { roles?: string[] } | null };
    roles?: { getRoles?(guildId: string): Record<string, Role>; getRolesSnapshot?(guildId: string): Record<string, Role> };
}

// Discord's own check, which answers for anyone; known by what it takes
const canRegex = /^(?:function\s*\w*\(\w+\)|\(?\w+\)?\s*=>)\s*\{\s*let\s*\{\s*permission:\s*\w+,\s*user:\s*\w+,\s*context:/;
const findCan = (): Discord["can"] => {
    const f = BdApi.Webpack.getModule<NonNullable<Discord["can"]>>((x: unknown) => typeof x === "function"
        && canRegex.test(Function.prototype.toString.call(x)), { searchExports: true });
    return typeof f === "function" ? f : undefined;
};

/** Whether something found in Discord has what the plugin uses of it. */
const has = <T extends object>(x: unknown, members: readonly (keyof T & string)[]): x is T =>
    (typeof x === "object" && x !== null || typeof x === "function") && members.every((name) => name in x);

const part = <T extends object>(x: unknown, ...members: (keyof T & string)[]): T | undefined =>
    has<T>(x, members) ? x : undefined;

type Optional = "can" | "members" | "roles";
type Parts = { readonly [K in Exclude<keyof Discord, Optional>]: Discord[K] | undefined };
const complete = (found: Parts): found is Pick<Discord, Exclude<keyof Discord, Optional>> =>
    Object.values(found).every((x) => x !== undefined);

/** Everything, or an error naming what is missing. */
export const findDiscord = (): Discord => {
    const { Webpack } = BdApi;
    const found: Parts = {
        queue: part<Queue>(Webpack.getByKeys("enqueue", "handleSend", "handleEdit"), "enqueue"),
        dispatcher: part<Dispatcher>(Webpack.getByKeys("actionLogger", { searchExports: true }), "dispatch"),
        users: part<Discord["users"]>(Webpack.getStore("UserStore"), "getUser", "getCurrentUser"),
        channels: part<Discord["channels"]>(Webpack.getStore("ChannelStore"), "getChannel", "getDMFromUserId"),
        guilds: part<Discord["guilds"]>(Webpack.getStore("GuildStore"), "getGuild"),
        selected: part<Discord["selected"]>(Webpack.getStore("SelectedChannelStore"), "getChannelId"),
        relationships: part<Discord["relationships"]>(Webpack.getStore("RelationshipStore"), "isFriend"),
        permissions: part<Discord["permissions"]>(Webpack.getStore("PermissionStore"), "can"),
        privateChannels: part<Discord["privateChannels"]>(
            Webpack.getByKeys("openPrivateChannel", "ensurePrivateChannel", "closePrivateChannel"), "ensurePrivateChannel"),
        cloudUpload: part<Discord["cloudUpload"]>(
            Webpack.getByPrototypeKeys("upload", "uploadFileToCloud", { searchExports: true }), "prototype"),
        cloudHelper: part<Discord["cloudHelper"]>(Webpack.getByKeys("getUploadPayload"), "getUploadPayload"),
        uploader: part<Discord["uploader"]>(Webpack.getByPrototypeKeys("uploadFiles", { searchExports: true }), "prototype"),
        http: part<Discord["http"]>(Webpack.getByKeys("get", "post", "put", "patch", "del", { searchExports: true }), "post"),
        messages: part<Discord["messages"]>(Webpack.getStore("MessageStore"), "getMessage"),
        actions: part<Discord["actions"]>(Webpack.getByKeys("sendMessage", "editMessage", "_sendMessage"), "_sendMessage"),
    };
    if (!complete(found))
        throw new Error("not found in Discord: "
            + Object.entries(found).filter(([, x]) => x === undefined).map(([name]) => name).join(", "));
    return {
        ...found, can: findCan(),
        members: part<NonNullable<Discord["members"]>>(Webpack.getStore("GuildMemberStore")),
        roles: part<NonNullable<Discord["roles"]>>(Webpack.getStore("GuildRoleStore")),
    };
};

/** How the plugin puts itself in front of Discord's functions. */
export interface Patching {
    instead(target: object, name: string, f: (self: any, args: any[], original: (...args: any[]) => any) => unknown): unknown;
    after(target: object, name: string, f: (self: any, args: any[], result: any) => unknown): unknown;
}

const ADMINISTRATOR = 0x8n;
const THREADS: readonly number[] = [10, 11, 12];

/** The roles of a guild, wherever this version of Discord keeps them. */
export const guildRoles = (d: Discord, guildId: string): Record<string, Role> =>
    d.roles?.getRoles?.(guildId) ?? d.roles?.getRolesSnapshot?.(guildId)
    ?? d.guilds.getGuild(guildId)?.roles ?? {};

/**
 * Whether `user` has `permission` in `channel`, by Discord's own check. Where
 * that is not found it is worked out from roles and overwrites the same way, and
 * is false where those are not known.
 */
export const can = (d: Discord, permission: bigint, user: User, channel: Channel): boolean => {
    if (d.can) return d.can({ permission, user, context: channel });
    const parent = THREADS.includes(channel.type) && channel.parent_id
        ? d.channels.getChannel(channel.parent_id) : undefined;
    if (parent) return can(d, permission, user, parent);
    if (user.id === d.users.getCurrentUser().id) return d.permissions.can(permission, channel);
    const guildId = channel.guild_id;
    if (guildId == null) return true;
    if (d.guilds.getGuild(guildId)?.ownerId === user.id) return true;
    const mine = d.members?.getMember?.(guildId, user.id)?.roles;
    if (mine == null) return false;
    const roles = guildRoles(d, guildId);
    const base = [guildId, ...mine].reduce((bits, id) => bits | BigInt(roles[id]?.permissions ?? 0n), 0n);
    if (base & ADMINISTRATOR) return true;
    const overwrites = channel.permissionOverwrites ?? {};
    const over = (bits: bigint, ids: string[]): bigint => {
        const set = ids.map((id) => overwrites[id]).filter((o) => o != null);
        const deny = set.reduce((b, o) => b | BigInt(o.deny), 0n);
        const allow = set.reduce((b, o) => b | BigInt(o.allow), 0n);
        return (bits & ~deny) | allow;
    };
    return (over(over(over(base, [guildId]), mine), [user.id]) & permission) !== 0n;
};

export const nonce = (): string =>
    (BigInt(Date.now() - 14200704e5 /*DISCORD_EPOCH*/) << 22n).toString();

/** Names people and channels in a descriptor. */
export const formatDescriptor = (d: Discord, descriptor: string): string =>
    descriptor
        .replace(/<@(\d{1,20})>/g, (_, id) => d.users.getUser(id)?.username ?? id)
        .replace(/<#(\d{1,20})>/g, (text, id) => {
            const channel = d.channels.getChannel(id);
            if (channel == null) return text;
            if (channel.guild_id == null) return channel.name ?? text;
            return `${d.guilds.getGuild(channel.guild_id)?.name ?? ""} #${channel.name}`;
        });

/** A user's name as shown in questions. */
export const nameOf = (d: Discord, user: User): string =>
    user.username ?? d.users.getUser(user.id)?.username ?? user.id;
