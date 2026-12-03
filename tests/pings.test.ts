/** Who may ping whom, on servers made by dpytest (see vectors/README.md). */
import { create } from "../src/db";
import { can } from "../src/discord";
import { key } from "../src/keys";
import { encode } from "../src/message";
import { checks, ok } from "./lib/check";
import { usePage, wait } from "./lib/page";
import { joinNew, joinOld, setting, world } from "./lib/world";
import servers from "./vectors/servers.json";
import permissions from "./vectors/permissions.json";

const BITS: Record<string, bigint> = { mention_everyone: 0x20000n, embed_links: 0x4000n, send_messages: 0x800n, view_channel: 0x400n };
const rolesOf = (c: any) => Object.fromEntries(Object.values<any>(c.roles).map((r) => [r.id, { ...r, permissions: BigInt(r.permissions) }]));
const channelOf = (c: any) => ({
    id: c.channel, type: 0, guild_id: c.guild, name: "c",
    permissionOverwrites: Object.fromEntries(c.overwrites.map((o: any) => [o.id, { ...o, allow: BigInt(o.allow), deny: BigInt(o.deny) }])),
});

usePage();
checks(async () => {
    // the plugin's own check, used where Discord's is not found
    for (const c of permissions as any[]) {
        const discord: any = {
            users: { getCurrentUser: () => ({ id: "me" }) }, channels: { getChannel() {} },
            guilds: { getGuild: () => ({ id: c.guild, ownerId: c.owner }) },
            members: { getMember: () => ({ roles: c.mine }) }, roles: { getRoles: () => rolesOf(c) },
        };
        for (const [name, bit] of Object.entries(BITS))
            ok("may " + name, can(discord, bit, { id: c.user, username: "x" }, channelOf(c)) === c.answers[name], c);
    }
    // the same pings from both plugins
    const state = await create(""), mine = state.db.personalKeyHash, k = (await key(state, mine))!;
    for (const c of servers as any[]) {
        Object.assign(setting, {
            memberRoles: c.mine, channel: channelOf(c), guild: { id: c.guild, name: "G", ownerId: c.owner, roles: rolesOf(c) },
            can: (permission: bigint) => c.answers[Object.keys(BITS).find((name) => BITS[name] === permission)!],
        });
        const message = {
            id: "1", channel_id: c.channel, guild_id: c.guild, content: await encode(k, mine, c.text), author: { id: c.user, username: "x", discriminator: "0" },
            mentions: [], mention_roles: [], mention_everyone: false, embeds: [], attachments: [], timestamp: new Date().toISOString(),
        };
        const db = { ...state.db, channels: { [c.channel]: { k: mine, e: 1, l: 1, d: "x" } } }, w = world();
        const o = await joinOld("11", "22", w.wire, structuredClone(db)), n = await joinNew("11", "22", w.wire, { ...state, db: structuredClone(db) });
        for (const p of [o, n]) p.dispatch({ type: "MESSAGE_CREATE", message: structuredClone(message) });
        await wait(25);
        const pick = ({ content, mention_everyone, mention_roles }: any) => JSON.stringify([content, mention_everyone, mention_roles]);
        ok("the same pings: " + c.text, pick(o.seen.get("1")) === pick(n.seen.get("1")), [pick(o.seen.get("1")), pick(n.seen.get("1"))]);
        o.close(); n.close();
    }
});
