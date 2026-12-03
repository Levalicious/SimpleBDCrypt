import * as html from "./html";
import { first, on } from "./windows";

export interface KeyOption { readonly hash: string; readonly descriptor: string; readonly selected: boolean }

/** What the bar shows, and what its buttons do. */
export interface MenuModel {
    encrypting(): boolean;
    current(): { readonly descriptor: string; readonly trusted: boolean };
    options(): readonly KeyOption[];
    isDm(): boolean;
    toggle(): void;
    select(hash: string): void;
    exportDb(plain: boolean): void;
    newDb(): void;
    newPassword(): void;
    exchange(): void;
    groupKey(): void;
    keyManager(): void;
    channelManager(): void;
    visualize(): void;
    share(): void;
}

const element = (markup: string): HTMLElement => {
    const div = document.createElement("div");
    div.innerHTML = markup;
    return div;
};

/**
 * The channel's name in its header. Discord's class names change from build to
 * build, so it is found from the list of messages: the heading of the nearest
 * section around it.
 */
const findTitle = (): Element | null => {
    const known = document.querySelector(html.HeaderBarChannelNameSelector);
    if (known !== null) return known;
    const messages = document.querySelector('[data-list-id="chat-messages"]');
    for (let e = messages?.parentElement; e; e = e.parentElement) {
        const heading = e.querySelector("section :is(h1, h2, h3)");
        if (heading !== null && !messages!.contains(heading)) {
            const section = heading.closest("section")!;
            // as high as it is still alone in its place, so as not to land inside a button
            let title: Element = heading;
            while (title.parentElement && title.parentElement !== section && title.parentElement.children.length === 1)
                title = title.parentElement;
            return title;
        }
    }
    return null;
};

const RETRIES = 10, RETRY = 400;

/** The lock and key list in a channel's header. */
export class MenuBar {
    private stylesheet = document.createElement("style");
    private onStyle = document.createElement("style");
    private keySelect = element(html.keySelectHtml);
    private menu = element(html.menuHtml);
    private buttonOn = element(html.toggleOnButtonHtml);
    private buttonOff = element(html.toggleOffButtonHtml);
    private observer = new MutationObserver(() => {
        if (!this.keySelect.isConnected) this.update();
    });
    private retry: ReturnType<typeof setTimeout> | undefined;

    constructor(private model: MenuModel) {
        this.stylesheet.textContent = html.menuBarCss;
        this.onStyle.textContent = html.toggledOnCss;
        document.head.appendChild(this.stylesheet);
        document.body.appendChild(this.menu);
        this.wireMenu();
        this.wireKeys();
        const app = document.getElementById("app-mount") ?? document.body;
        this.observer.observe(app, { childList: true, subtree: true });
        this.update();
    }

    private wireMenu(): void {
        const menu = first<HTMLElement>(this.menu, "SDC_MENU");
        const focus = first<HTMLElement>(this.menu, "SDC_FOCUS");
        const actions: Record<string, (e: MouseEvent) => void> = {
            SDC_EXPORTDB: (e) => this.model.exportDb(e.ctrlKey),
            SDC_NEWDB: () => this.model.newDb(),
            SDC_NEWDBKEY: () => this.model.newPassword(),
            SDC_KEYEXCHANGE: () => this.model.exchange(),
            SDC_NEWKEY: () => this.model.groupKey(),
            SDC_KEYMANAGER: () => this.model.keyManager(),
            SDC_CHMANAGER: () => this.model.channelManager(),
            SDC_KEYART: () => this.model.visualize(),
            SDC_KEYSHARE: () => this.model.share(),
        };
        for (const [name, action] of Object.entries(actions)) on(menu, name, "mousedown", action);
        for (const button of [this.buttonOn, this.buttonOff]) {
            button.addEventListener("click", () => this.model.toggle());
            button.addEventListener("contextmenu", (e) => {
                e.preventDefault();
                menu.style.left = e.clientX + "px";
                menu.style.top = e.clientY + "px";
                menu.style.visibility = "visible";
                focus.focus();
            });
        }
        focus.addEventListener("blur", () => { menu.style.visibility = "hidden"; });
    }

    private wireKeys(): void {
        const dropdown = first<HTMLInputElement>(this.keySelect, "SDC_DROPDOWN");
        const options = first<HTMLElement>(this.keySelect, "SDC_OPTIONS");
        dropdown.addEventListener("click", () => {
            if (dropdown.checked)
                options.replaceChildren(...this.model.options().map((key) => {
                    const a = document.createElement("a");
                    a.textContent = key.descriptor;
                    if (key.selected) a.style.backgroundColor = "rgba(0,0,0,.2)";
                    else a.addEventListener("mousedown", () => this.model.select(key.hash));
                    return a;
                }));
            options.style.visibility = dropdown.checked ? "visible" : "hidden";
        });
        dropdown.addEventListener("blur", () => {
            if (dropdown.matches(":hover")) return;
            dropdown.checked = false;
            options.style.visibility = "hidden";
        });
    }

    update(tries = 0): void {
        clearTimeout(this.retry);
        const title = findTitle();
        if (title === null) {
            if (tries < RETRIES) this.retry = setTimeout(() => this.update(tries + 1), (tries + 1) * RETRY);
            return;
        }
        const encrypting = this.model.encrypting();
        const { descriptor, trusted } = this.model.current();
        const selected = first<HTMLElement>(this.keySelect, "SDC_SELECTED");
        selected.textContent = descriptor;
        selected.style.color = trusted ? html.BaseColor : "";
        if (!this.keySelect.isConnected) title.insertAdjacentElement("afterend", this.keySelect);
        const [shown, hidden] = encrypting ? [this.buttonOff, this.buttonOn] : [this.buttonOn, this.buttonOff];
        hidden.remove();
        if (!shown.isConnected) title.insertAdjacentElement("afterend", shown);
        if (encrypting) document.head.appendChild(this.onStyle);
        else this.onStyle.remove();
        const dm = this.model.isDm();
        first<HTMLElement>(this.menu, "SDC_DMMENU").style.display = dm ? "" : "none";
        first<HTMLElement>(this.menu, "SDC_GROUPMENU").style.display = dm ? "none" : "";
    }

    close(): void {
        clearTimeout(this.retry);
        this.observer.disconnect();
        for (const e of [this.stylesheet, this.onStyle, this.keySelect, this.menu, this.buttonOn, this.buttonOff])
            e.remove();
    }
}
