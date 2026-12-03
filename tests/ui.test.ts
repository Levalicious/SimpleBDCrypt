/** The windows, the menu bar, and finding Discord's parts. */
import * as W from "../src/ui/windows";
import { MenuBar } from "../src/ui/menubar";
import { findDiscord } from "../src/discord";
import { checks, ok } from "./lib/check";
import { JSDOM } from "./lib/page";

const g: any = globalThis;
const w: any = new JSDOM('<body><div id="app-mount"><main><section aria-label="x"><div><h1>name</h1></div></section><ul data-list-id="chat-messages"></ul></main></div></body>').window;
for (const k of ["document", "Element", "HTMLElement", "HTMLInputElement", "HTMLCanvasElement", "MutationObserver"]) g[k] = w[k];
w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {}, set: () => true });
const d = w.document, click = (c: string) => d.querySelector("." + c).dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
const s = new w.AbortController().signal; const sig = new AbortController().signal; void s; const t = ok;
checks(async () => {
  let p: any = W.unlockWindow(sig); d.querySelector(".SDC_PASSWORD").value = "pw"; d.querySelector("form").dispatchEvent(new w.Event("submit", { cancelable: true })); t("unlock", (await p).password === "pw" && !d.querySelector("form"));
  p = W.newDbWindow(sig); click("SDC_IMPORT"); t("new database", (await p) === "import");
  p = W.newPasswordWindow(sig); click("SDC_CANCEL"); t("new password", (await p) === null);
  let got: any[] = []; p = W.keyManagerWindow([{ hash: "h", rawDescriptor: "raw", descriptor: "<b>x", lastseen: 1, hidden: false, isGroup: true, trusted: true, isProtected: false }], { describe: (h, x) => { got.push(h, x); return x; }, hide: (h, x) => { got.push(x); }, remove: (h) => { got.push("gone"); } }, sig);
  click("SDC_EDITDESCRIPTOR"); const i = d.querySelector(".SDC_DESCRIPTORINPUT"); t("key manager edits", i.value === "raw"); i.value = "new"; i.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); click("SDC_DELETE"); click("SDC_CLOSE"); await p; t("...and deletes", got.join() === "h,new,gone");
  p = W.channelManagerWindow([{ id: "1", descriptor: "c", lastseen: 1 }], (x) => { got.push(x); }, sig); click("SDC_DELETE"); click("SDC_CLOSE"); await p; t("channel manager", got.at(-1) === "1");
  p = W.shareKeyWindow([{ hash: "k", descriptor: "c", lastseen: 1 }], (x) => { got.push(x); }, sig); click("SDC_SHARE"); click("SDC_CLOSE"); await p; t("share keys", got.at(-1) === "k");
  p = W.visualizerWindow("AAAAAAAAAAAAAAAAAAAAAA==", sig); click("SDC_KEYTRUST"); t("key picture", await p);
  const pop = new W.Popups(); p = pop.ask("q", true, sig); click("SDC_OK"); t("popup", await p);
  const calls: string[] = []; const model: any = new Proxy({}, { get: (_, k: string) => (...a: any[]) => { calls.push(k); return k === "current" ? { descriptor: "my key", trusted: true } : k === "options" ? [{ hash: "z", descriptor: "o", selected: false }] : k === "isDm" ? true : false; } });
  const bar = new MenuBar(model); t("menu bar appears", d.querySelector(".SDC_TOGGLE") && d.querySelector(".SDC_SELECTED").textContent === "my key"); d.querySelector(".SDC_DROPDOWN").click(); t("key list", d.querySelector(".SDC_OPTIONS a").textContent === "o"); d.querySelector(".SDC_KEYMANAGER").dispatchEvent(new w.MouseEvent("mousedown")); t("menu", calls.includes("keyManager")); bar.close(); t("and goes", !d.querySelector(".SDC_TOGGLE"));
  // finding Discord's parts
  class Store0 { getUser() {} getCurrentUser() {} getChannel() {} getDMFromUserId() {} getGuild() {} getChannelId() {} isFriend() {} can() {} getMessage() {} } class Cls { upload() {} uploadFiles() {} }
  const mod: any = { enqueue() {}, dispatch() {}, ensurePrivateChannel() {}, getUploadPayload() {}, post() {}, _sendMessage() {} }; const can = new Function("e", "let{permission:t,user:n,context:i}=e;return true"); const api = (over: any = {}) => ({ Webpack: { getStore: () => new Store0(), getByKeys: () => mod, getByPrototypeKeys: () => Cls, getModule: () => can, ...over } });
  g.BdApi = api(); const f = findDiscord(); t("Discord's parts are found", f.users && f.cloudUpload.prototype && f.can);
  g.BdApi = api({ getByPrototypeKeys: () => undefined, getModule: () => undefined }); let e = ""; try { findDiscord(); } catch (x: any) { e = x.message; } t("missing ones are all named", e === "not found in Discord: cloudUpload, uploader"); 
});
