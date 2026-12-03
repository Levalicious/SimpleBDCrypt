/** The parts of Discord the plugin uses, with only the fields it uses. */

export interface User { id: string; username: string; discriminator?: string }
export interface Channel {
    id: string; type: number; name?: string; guild_id?: string | null; parent_id?: string | null;
    recipients?: string[];
    permissionOverwrites?: Record<string, { id: string; type: number; allow: bigint; deny: bigint }>;
}
export interface Role { id: string; permissions: bigint; mentionable?: boolean }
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
    message?: { channelId: string; content?: string; nonce?: string; [field: string]: unknown };
}
export interface SendResult { ok?: boolean; [field: string]: unknown }
export interface Queue { enqueue(packet: Packet, callback: (result: SendResult) => void): unknown }

export interface Event {
    type: string;
    channelId?: string | null; guildId?: string | null;
    id?: string; ids?: string[];
    message?: Message;
    messages?: Message[] | Message[][];
    [field: string]: unknown;
}
export interface Dispatcher { dispatch(event: Event): unknown }

export interface Upload {
    channelId: string; filename: string; spoiler?: boolean;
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
const findCan = (): Discord["can"] =>
    (BdApi.Webpack.getModule as any)((f: unknown) => typeof f === "function"
        && canRegex.test(Function.prototype.toString.call(f)), { searchExports: true }) ?? undefined;

/** Everything, or an error naming what is missing. */
export const findDiscord = (): Discord => {
    const { Webpack } = BdApi;
    const store = (name: string): any => Webpack.getStore(name as any);
    const found: Record<string, any> = {
        queue: Webpack.getByKeys<any>("enqueue", "handleSend", "handleEdit"),
        dispatcher: Webpack.getByKeys<any>("actionLogger", { searchExports: true } as any),
        users: store("UserStore"),
        channels: store("ChannelStore"),
        guilds: store("GuildStore"),
        selected: store("SelectedChannelStore"),
        relationships: store("RelationshipStore"),
        permissions: store("PermissionStore"),
        privateChannels: Webpack.getByKeys<any>("openPrivateChannel", "ensurePrivateChannel", "closePrivateChannel"),
        cloudUpload: Webpack.getByPrototypeKeys<any>("upload", "uploadFileToCloud", { searchExports: true } as any),
        cloudHelper: Webpack.getByKeys<any>("getUploadPayload"),
        uploader: Webpack.getByPrototypeKeys<any>("uploadFiles", { searchExports: true } as any),
        http: Webpack.getByKeys<any>("get", "post", "put", "patch", "del", { searchExports: true } as any),
        messages: store("MessageStore"),
        actions: Webpack.getByKeys<any>("sendMessage", "editMessage", "_sendMessage"),
    };
    const missing = Object.keys(found).filter((name) => found[name] == null);
    if (missing.length) throw new Error("not found in Discord: " + missing.join(", "));
    return { ...found, can: findCan(), members: store("GuildMemberStore"), roles: store("GuildRoleStore") } as unknown as Discord;
};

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
