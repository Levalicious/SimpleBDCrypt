import * as html from "./html";
import { emojiHash } from "./emojihash";
import { util } from "../util";

/** Every window resolves when it closes, and closes if `signal` is aborted. */

export const escape = (text: string): string => {
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
};

export const on = (root: Element, className: string, event: string, f: (this: any, e: any) => void): void => {
    for (const element of root.getElementsByClassName(className)) element.addEventListener(event, f);
};
/** The element of that class, which is of that kind. */
export const first = <T extends Element>(root: Element, className: string, kind: new () => T): T => {
    const element = root.getElementsByClassName(className)[0];
    if (!(element instanceof kind)) throw new Error("no " + className);
    return element;
};

const formatTime = (timestamp: number): string => {
    const offset = new Date().getTimezoneOffset() * 60000;
    const today = new Date(Date.now() - offset).toISOString().slice(0, 10);
    const [date, time] = new Date(timestamp - offset).toISOString().split("T");
    return `${date === today ? "Today at" : date} ${time.slice(0, 5)}`;
};

const open = <T>(markup: string, signal: AbortSignal, closed: T, fill: (root: HTMLElement, close: (result: T) => void) => void): Promise<T> => {
    const root = document.createElement("div");
    return new Promise<T>((resolve) => {
        if (signal.aborted) return resolve(closed);
        signal.addEventListener("abort", () => resolve(closed), { once: true });
        root.innerHTML = markup;
        fill(root, resolve);
        document.body.appendChild(root);
    }).finally(() => root.remove());
};

const password = (root: Element): string => first(root, "SDC_PASSWORD", HTMLInputElement).value;

/** A password, or what else was chosen. */
export type Unlocking = { readonly password: string } | "new" | "cancel";
export const unlockWindow = (signal: AbortSignal): Promise<Unlocking> =>
    open<Unlocking>(html.unlock, signal, "cancel", (root, close) => {
        on(root, "SDC_UNBLOCK", "submit", (e) => { e.preventDefault(); close({ password: password(root) }); });
        on(root, "SDC_NEWDB", "click", () => close("new"));
        on(root, "SDC_CANCEL", "click", () => close("cancel"));
    });

export type NewDb = { readonly password: string } | "import" | "secondary" | "cancel";
export const newDbWindow = (signal: AbortSignal): Promise<NewDb> =>
    open<NewDb>(html.newDb, signal, "cancel", (root, close) => {
        on(root, "SDC_CREATEDB", "submit", (e) => { e.preventDefault(); close({ password: password(root) }); });
        on(root, "SDC_IMPORT", "click", () => close("import"));
        on(root, "SDC_SECONDARY", "click", () => close("secondary"));
        on(root, "SDC_CANCEL", "click", () => close("cancel"));
    });

export const newPasswordWindow = (signal: AbortSignal): Promise<string | null> =>
    open<string | null>(html.newPassword, signal, null, (root, close) => {
        on(root, "SDC_CHANGEPASSWORD", "submit", (e) => { e.preventDefault(); close(password(root)); });
        on(root, "SDC_CANCEL", "click", () => close(null));
    });

/** A file the user picks, or null. */
export const pickFile = (accept: string): Promise<ArrayBuffer | null> =>
    new Promise<File | null>((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = accept;
        input.style.display = "none";
        input.addEventListener("change", () => resolve(input.files?.[0] ?? null));
        input.addEventListener("cancel", () => resolve(null));
        document.body.appendChild(input);       // keeps it from being collected while it is open
        input.click();
        input.remove();
    }).then((file) => file?.arrayBuffer() ?? null);

interface Row { readonly descriptor: string; readonly lastseen: number }

/** A window with a list: `fill` makes each row's element. */
const listWindow = <T extends Row>(markup: string, rows: readonly T[], signal: AbortSignal, fill: (row: T, item: HTMLElement, list: HTMLElement) => void): Promise<void> =>
    open<void>(markup, signal, undefined, (root, close) => {
        on(root, "SDC_CLOSE", "click", () => close());
        const list = first(root, "SDC_LIST", HTMLElement);
        for (const row of rows) {
            const item = document.createElement("div");
            fill(row, item, list);
            list.appendChild(item);
        }
    });

const heading = (row: Row, edit = ""): string =>
    `<div><h6 class="SDC_DESCRIPTOR">${escape(row.descriptor)}${edit}</h6><p>${formatTime(row.lastseen)}</p></div>`;

export interface KeyRow extends Row {
    readonly hash: string; readonly rawDescriptor: string; readonly hidden: boolean;
    readonly isGroup: boolean; readonly trusted: boolean; readonly isProtected: boolean;
}
export interface KeyActions {
    /** gives the descriptor as it is now shown */
    describe(hash: string, descriptor: string): string;
    hide(hash: string, hidden: boolean): void;
    remove(hash: string): void;
}

const EDIT = ` <a class="SDC_EDITDESCRIPTOR sdc-edit"></a>`;

export const keyManagerWindow = (rows: readonly KeyRow[], actions: KeyActions, signal: AbortSignal): Promise<void> =>
    listWindow(html.keyManager, rows, signal, (row, item, list) => {
        let raw = row.rawDescriptor, shown = row.descriptor;
        item.innerHTML = heading(row, EDIT)
            + `<div class="sdc-listbox sdc-listcheckbox"><label><input type="checkbox" class="SDC_SETHIDDEN" style="display:none"${row.hidden ? " checked" : ""}${row.isGroup ? "" : " disabled"}><p></p></label></div>`
            + `<div class="sdc-listbox"><button type="button" class="SDC_DELETE sdc-rbtn" style="margin:0 4px"${row.isProtected ? " disabled" : ""}>Delete</button></div>`;
        const title = first(item, "SDC_DESCRIPTOR", HTMLElement);
        if (row.trusted) title.style.color = html.BaseColor;
        const edit = () => {
            title.innerHTML = `<input type="text" class="SDC_DESCRIPTORINPUT" style="width:320px">`;
            const input = first(title, "SDC_DESCRIPTORINPUT", HTMLInputElement);
            input.value = raw;
            input.addEventListener("keydown", (e) => {
                if (e.key !== "Enter" && e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                if (e.key === "Enter") { raw = input.value; shown = actions.describe(row.hash, raw); }
                title.innerHTML = escape(shown) + EDIT;
                on(title, "SDC_EDITDESCRIPTOR", "click", edit);
            });
            input.focus();
        };
        on(item, "SDC_EDITDESCRIPTOR", "click", edit);
        on(item, "SDC_SETHIDDEN", "change", function () { actions.hide(row.hash, this.checked); });
        on(item, "SDC_DELETE", "click", () => { actions.remove(row.hash); list.removeChild(item); });
    });

export const channelManagerWindow = (rows: readonly (Row & { readonly id: string })[], remove: (id: string) => void, signal: AbortSignal): Promise<void> =>
    listWindow(html.channelManager, rows, signal, (row, item, list) => {
        item.innerHTML = heading(row)
            + `<div class="sdc-listbox"><button type="button" class="SDC_DELETE sdc-rbtn" style="margin:0 4px">Delete</button></div>`;
        on(item, "SDC_DELETE", "click", () => { remove(row.id); list.removeChild(item); });
    });

export const shareKeyWindow = (rows: readonly (Row & { readonly hash: string })[], share: (hash: string) => void, signal: AbortSignal): Promise<void> =>
    listWindow(html.shareKey, rows, signal, (row, item) => {
        item.innerHTML = heading(row)
            + `<div class="sdc-listbox"><button type="button" class="SDC_SHARE sdc-wbtn" style="margin:0 4px">Share</button></div>`;
        on(item, "SDC_SHARE", "click", function () { share(row.hash); this.disabled = true; });
    });

/** Resolves to whether the key's trust is to be toggled. */
export const visualizerWindow = (hash: string, signal: AbortSignal): Promise<boolean> =>
    open<boolean>(html.visualizer, signal, false, (root, close) => {
        on(root, "SDC_CLOSE", "click", () => close(false));
        on(root, "SDC_KEYTRUST", "click", () => close(true));
        emojiHash(first(root, "SDC_ART", HTMLCanvasElement), util.Base64ToBytes(hash).buffer);
    });

/** Popups in the corner. */
export class Popups {
    private root = document.createElement("div");

    constructor() { document.body.appendChild(this.root); }

    ask(text: string, ontop: boolean, signal: AbortSignal): Promise<boolean> {
        const popup = document.createElement("div");
        return new Promise<boolean>((resolve) => {
            if (signal.aborted) return resolve(false);
            signal.addEventListener("abort", () => resolve(false), { once: true });
            popup.innerHTML = `<div class="sdc sdc-window" style="width:280px;position:fixed;right:50px;bottom:60px">
    <div style="margin:20px;word-break:break-all;word-break:break-word">${escape(text)}</div>
    <div class="sdc-footer" style="padding:10px">
        <button type="button" class="SDC_CANCEL sdc-lnkbtn" style="min-width:96px"><p>Cancel</p></button>
        <button type="button" class="SDC_OK sdc-btn" style="min-width:96px">OK</button>
    </div>
</div>`;
            on(popup, "SDC_OK", "click", () => resolve(true));
            on(popup, "SDC_CANCEL", "click", () => resolve(false));
            if (!this.root.isConnected) document.body.appendChild(this.root);
            if (ontop) this.root.appendChild(popup);
            else this.root.prepend(popup);
        }).finally(() => popup.remove());
    }

    close(): void { this.root.remove(); }
}
