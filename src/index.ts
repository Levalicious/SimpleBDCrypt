import { hookSend } from "./send";

export default class SimpleBDCrypt implements BetterDiscord.PluginInstance {
    constructor(private meta: BetterDiscord.Addon) {}
     
    start() {
      // const log = (...x: any[]) => BdApi.Logger.log(this.meta.name, ...x);
      hookSend(this.meta.name);
    }
     
    stop() {
      BdApi.Patcher.unpatchAll(this.meta.name);
    }
  }
