/** Opening encrypted files, and clicks on them. */
import { catchLinks, openAttachment, encryptName } from "../src/files";
import crypt from "../src/crypt";
import { checks, ok } from "./lib/check";
import { JSDOM } from "./lib/page";

const g: any = globalThis;
const w: any = new JSDOM("<body></body>", { url: "https://discord.com/" }).window; g.document = w.document; g.Element = w.Element; w.URL = URL;
let n = 0, saved: string[] = []; URL.createObjectURL = () => "blob:https://discord.com/" + ++n; URL.revokeObjectURL = () => {}; w.HTMLAnchorElement.prototype.click = function (this: any) { saved.push(this.download); };
g.Image = class { l: any = {}; naturalWidth = 9; naturalHeight = 9; addEventListener(e: string, f: any) { this.l[e] = f; } set src(_: string) { setTimeout(() => this.l.load(), 1); } };
checks(async () => {
  const raw = crypt.aes.getRandomBytes(32), key = await crypt.aes.importKey(raw), hash = Buffer.from(await crypt.hash.sha512_128(raw)).toString("base64"); const data = await crypt.aes.encrypt(key, new Uint8Array([1, 2]));
  g.BdApi = { Net: { fetch: async () => new Response(data) } };
  const ctx: any = { store: { state: { db: { keys: { [hash]: { k: Buffer.from(raw).toString("base64") } }, isEncrypted: false }, session: {} }, db: { channels: {} }, session: { channelId: "1" } }, log: console.log, toast: console.log, bus: {}, signal: new w.AbortController().signal };
  catchLinks(ctx.signal); const A = async (name: string) => openAttachment(ctx, key, hash, { id: "1", channel_id: "1" } as any, { filename: await encryptName(key, name), url: "https://cdn.discordapp.com/x/" + encodeURIComponent(name) });
  const press = async (href: string, button: number) => { saved = []; let reached = false; const a = w.document.createElement("a"); a.href = href; a.onclick = a.onauxclick = (e: any) => { reached = true; e.preventDefault(); }; w.document.body.appendChild(a); a.dispatchEvent(new w.MouseEvent(button ? "auxclick" : "click", { bubbles: true, cancelable: true, button })); await new Promise((r) => setTimeout(r, 30)); a.remove(); return [reached ? "Discord" : "plugin", saved.join()].join(" "); };
  const none = { embeds: [], attachments: [] }, sig = new AbortController().signal;
  const pic: any = await A("p.png"); const s1 = (await pic.load(ctx, sig))({ embeds: [pic.embed], attachments: [] }); const e = s1.embeds[0];
  const file: any = await A("f.txt"); const hid: any = await A("SPOILER_p.png"); const s2 = (await hid.load(ctx, sig))({ embeds: [pic.embed], attachments: [file.attachment] }); const h = s2.attachments[1];
  ok("a picture is shown as an embed", e.type === "image" && s1.attachments.length === 0 && e.thumbnail.width === 9, e);
  ok("a spoiler shows nothing before it loads", !hid.embed && !hid.attachment);
  ok("...and then is a hidden attachment", (h.flags & 8) === 8 && h.filename === "SPOILER_p.png" && h.url.startsWith("blob:") && h.proxy_url === h.url && h.width === 9 && h.content_type === "image/png", h);
  ok("...next to the others", s2.attachments[0].filename === "f.txt" && s2.embeds.length === 1);
  for (const [name, url] of [["picture", e.url], ["spoiler", h.url]]) {
    ok(name + ": left click is Discord's", await press(url, 0) === "Discord ");
    ok(name + ": middle click saves", (await press(url, 1)).startsWith("plugin "));
    ok(name + ": right click is Discord's", await press(url, 2) === "Discord ");
  }
  ok("file: left click saves", await press(file.attachment.url, 0) === "plugin f.txt");
  ok("another link is left alone", await press("https://a.com/", 0) === "Discord ");
});
