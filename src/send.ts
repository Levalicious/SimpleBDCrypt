/** Puts the plugin between Discord and what it sends. */
import type { Gate } from "./gate";
import type { Patching } from "./discord";
import { encrypts } from "./channels";
import { hookForumPosts, hookMessages, hookQueue } from "./send/texts";
import { hookFingerprint, hookUploadData, hookUploadPayload, hookUploadSend, hookUploadStart } from "./send/uploads";

export const hookSend = (gate: Gate, { Patcher: patch }: { readonly Patcher: Patching }): void => {
    /** whether a channel is encrypted, unlocked or not */
    const closed = (channelId: string): boolean => gate.ctx
        ? encrypts(gate.ctx.store.state, gate.discord, channelId) : gate.shut(channelId);

    hookQueue(patch, gate);
    hookMessages(patch, gate);
    hookForumPosts(patch, gate, closed);
    hookUploadStart(patch, gate, closed);
    hookFingerprint(patch, gate);
    hookUploadPayload(patch, gate);
    hookUploadData(patch, gate);
    hookUploadSend(patch, gate, closed);
};
