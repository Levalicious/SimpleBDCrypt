import { msg } from "./message";

interface SendPacket {
    type: 0;
    message: { channelId: string; content: string; attachments?: unknown[] };
} 

interface EditPacket {
    type: 1;
    message: { channelId: string; messageId: string; content: string };
} 

type Packet = SendPacket | EditPacket;

interface MessageQueue {
    enqueue(packet: Packet, callback: (result: unknown) => void): void;
} 


export function hookSend(plugin: string) {
    const queue = BdApi.Webpack.getByKeys<MessageQueue>("enqueue", "handleSend", "handleEdit");
    if (!queue) throw new Error("MessageQueue not found");

    BdApi.Patcher.instead(plugin, queue, "enqueue",
        async (thisObject, args, original) => {
            const packet = args[0];
            
            if (packet.message?.channelId != "") {
                original.apply(thisObject, args);
                return;
            }

            try {
                if (packet.type !== 0 && packet.type !== 1) throw new Error("Unknown message type");
                if (typeof packet.message.content !== "string") throw new Error("No text");
                if (packet.type === 0 && packet.message.attachments != null) throw new Error("Message has attachments");
                if (packet.message.content === '') throw new Error("Empty message");

                const ctext = await msg.makeMessage(new Uint8Array(32).fill(1), packet.message.content);
                if (ctext.length > 2000) throw new Error("Ciphertext too long");

                packet.message.content = ctext;
            } catch (err) {
                BdApi.UI.showToast("Message not sent: " + err, { type: "error" });
                return;
            }
            
            original.apply(thisObject, args);
        }
    )
}