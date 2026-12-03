import { inDb, put, drop, type Apply, type ChannelConfig, type Db, type State } from "./state";
import type { Discord } from "./discord";

export const DM = 1;

export const blacklisted = ({ session }: State, guildId: string | null | undefined): 0 | 1 | 2 =>
    guildId == null ? 0 : session.blacklist[guildId] ?? 0;

/** What a channel's config says it is, before anyone renames it. */
const describe = (d: Discord, channelId: string): string => {
    const channel = d.channels.getChannel(channelId);
    return channel?.type === DM && channel.recipients
        ? `DM with <@${channel.recipients[0]}>` : `<#${channelId}>`;
};

export const newConfig = (d: Discord, db: Db, channelId: string, over: Partial<ChannelConfig> = {}): ChannelConfig => ({
    k: db.personalKeyHash, e: 0, l: Date.now(), d: describe(d, channelId), ...over,
});

/** Changes a channel's config, making it first if there is none. */
export const configure = (d: Discord, channelId: string, over: Partial<ChannelConfig>): Apply => inDb((db) => ({
    ...db,
    channels: put(db.channels, channelId, { ...(db.channels[channelId] ?? newConfig(d, db, channelId)), ...over }),
}));

/** Changes a channel's config if it has one. */
export const reconfigure = (channelId: string, over: Partial<ChannelConfig>): Apply => inDb((db) => db.channels[channelId]
    ? { ...db, channels: put(db.channels, channelId, { ...db.channels[channelId], ...over }) } : db);

/** No longer waiting for a system message. */
export const stopWaiting = (channelId: string): Apply => inDb((db) => {
    const config = db.channels[channelId];
    if (!config?.w) return db;
    const { w: _, ...rest } = config;
    return { ...db, channels: put(db.channels, channelId, rest) };
});

export const deleteConfig = (channelId: string): Apply =>
    inDb((db) => ({ ...db, channels: drop(db.channels, channelId) }));

export const guildOf = (d: Discord, channelId: string): string | null =>
    d.channels.getChannel(channelId)?.guild_id ?? null;

/** Whether what is sent in a channel is to be encrypted. */
export const encrypts = (state: State, d: Discord, channelId: string): boolean =>
    !!state.db.channels[channelId]?.e && blacklisted(state, guildOf(d, channelId)) !== 1;

export const currentKeyHash = ({ db, session }: State): string =>
    (session.channelId !== null ? db.channels[session.channelId]?.k : undefined) ?? db.personalKeyHash;
