/**
 * Files. One is encrypted when Discord starts uploading it, and goes up in that
 * form under a name that is encrypted too.
 */
import type { Gate } from "../gate";
import type { Patching, Upload } from "../discord";
import { encryptUpload } from "../files";
import { DRAFT, LOCKED, refuse } from "./refuse";

/** Encrypts a file, or takes it out of the message. */
export const hookUploadStart = (patch: Patching, gate: Gate, closed: (channelId: string) => boolean): void => {
    const { cloudUpload } = gate.discord;
    patch.instead(cloudUpload.prototype, "upload", (self: Upload, args, original) => {
        const upload = () => original.apply(self, args);
        if (!closed(self.channelId)) return upload();
        const { ctx } = gate;
        return (ctx ? encryptUpload(ctx, self) : Promise.reject(LOCKED)).then(({ file, hash }) => {
            self.ENCRYPTED_FILE = file;
            self.ENCRYPTED_HASH = hash;
            // neither converted, nor described, nor fingerprinted
            Object.assign(self, {
                allowOptimization: false, mimeType: "application/octet-stream", _originalMd5: null,
                currentSize: file.size, preCompressionSize: file.size,
            });
            return upload();
        }).catch((err: unknown) => {
            refuse(gate, err);
            gate.discord.dispatcher.dispatch({ type: "UPLOAD_ATTACHMENT_REMOVE_FILE", channelId: self.channelId, id: self.id, draftType: DRAFT });
        });
    });
};

/** Nothing is told about the plain file. */
export const hookFingerprint = (patch: Patching, gate: Gate): void => {
    const { cloudUpload } = gate.discord;
    if (typeof cloudUpload.prototype.buildOriginalMd5Headers === "function")
        patch.instead(cloudUpload.prototype, "buildOriginalMd5Headers", (self: Upload, args, original) =>
            original.apply(self.ENCRYPTED_FILE ? Object.assign(Object.create(self), { _originalMd5: null }) : self, args));
};

/** Its name and size are the encrypted file's. */
export const hookUploadPayload = (patch: Patching, gate: Gate): void => {
    patch.after(gate.discord.cloudHelper, "getUploadPayload", (_, [upload], result) => {
        const file = upload?.ENCRYPTED_FILE;
        return file ? { id: result.id, is_clip: false, filename: file.name, file_size: file.size } : result;
    });
};

/** The encrypted file goes up; the plain one is only lent away. */
export const hookUploadData = (patch: Patching, gate: Gate): void => {
    const { cloudUpload } = gate.discord;
    patch.instead(cloudUpload.prototype, "uploadFileToCloud", (self: Upload, args, original) => {
        const file = self.ENCRYPTED_FILE;
        if (!file) return original.apply(self, args);
        const { item } = self;
        self.item = { ...item, file };
        try { return original.apply(self, args); } finally { self.item = item; }
    });
};

/** Only encrypted files are sent, with nothing of the plain ones. */
export const hookUploadSend = (patch: Patching, gate: Gate, closed: (channelId: string) => boolean): void => {
    patch.instead(gate.discord.uploader.prototype, "uploadFiles", (self, args, original) => {
        const uploads: Upload[] = args[0] ?? [];
        if (uploads.some((u) => !u.ENCRYPTED_FILE && closed(u.channelId))) {
            const err = new Error("a file was added before encryption was turned on; add it again");
            refuse(gate, err);
            return Promise.reject(err);
        }
        for (const u of uploads)
            if (u.ENCRYPTED_FILE) {
                u.filename = u.ENCRYPTED_FILE.name;
                u.spoiler = false;              // the encrypted name says it
                u.item = { ...u.item, file: u.ENCRYPTED_FILE };
                u.description = u.clip = u.mimeType = u.durationSecs = u.waveform = undefined;
            }
        return original.apply(self, args);
    });
};
