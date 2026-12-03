import { crypt } from "./crypt";
import { Bytes, util } from "./util";

const messageRegex = /^([⠀-⣿]{16,}) `(?:SimpleDiscordCrypt|𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵)`$/;

export const msg = {
    makeMessage: async (keyBytes: Bytes, text: string): Promise<string> => {
        const keyid = await crypt.hash.sha512_128(keyBytes);
        const key = await crypt.aes.importKey(keyBytes);
        const ctext = await crypt.aes.encryptCompressString(key, text);
        return util.PayloadEncode(util.ConcatBuffers(keyid, ctext)) + ' `𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵`';
    },

    readMessage: async (keyBytes: Bytes, text: string): Promise<string | null> => {
        const messageMatch = messageRegex.exec(text);
        if (messageMatch === null) return null;

        const ctext = util.PayloadDecode(messageMatch[1]).buffer;
        const cid = util.BytesToBase64(ctext.slice(0, 16));
        const keyid = util.BytesToBase64(await crypt.hash.sha512_128(keyBytes));
        if (keyid != cid) return null;

        const key = await crypt.aes.importKey(keyBytes);
        return crypt.aes.decryptDecompressString(key, ctext.slice(16));
    }
}