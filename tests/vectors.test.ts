/** What the old plugin encrypted, kept in a file, is still read right. */
import crypt from "../src/crypt";
import { open, openPlain, read } from "../src/db";
import { keyBytes } from "../src/keys";
import { msg } from "../src/message";
import { util } from "../src/util";
import { checks, ok } from "./lib/check";
import { usePage } from "./lib/page";
import vectors from "./vectors/encryption.json";

usePage();
checks(async () => {
    const bytes = (text: string) => util.Base64ToBytes(text);
    for (const v of vectors.texts) {
        ok(`a text of ${v.text.length}`, await msg.readMessage(bytes(v.key), v.message) === v.text);
        const again = await msg.makeMessage(bytes(v.key), v.text);
        ok("...and written and read again", await msg.readMessage(bytes(v.key), again) === v.text);
        ok("...under the same key id", again.slice(0, 16) === v.message.slice(0, 16));
        ok("...but not by another key", await msg.readMessage(crypt.aes.getRandomBytes(32), v.message) === null);
    }
    for (const v of vectors.names)
        ok("a file's name: " + v.name, await crypt.aes.decryptString(await crypt.aes.importKey(bytes(v.key)), util.Base64urlToBytes(v.encrypted)) === v.name);
    for (const v of vectors.hashes) {
        ok("half a hash", util.BytesToBase64(await crypt.hash.sha512_128str(v.text)) === v.half);
        ok("a whole one", util.BytesToBase64(await crypt.hash.sha512_256str(v.text)) === v.full);
    }
    for (const v of vectors.secrets)
        ok("a shared secret", util.BytesToBase64(await crypt.dh.getSecret(
            await crypt.dh.importPrivateKey(bytes(v.private)), await crypt.dh.importPublicKey(bytes(v.public)))) === v.secret);
    for (const v of vectors.backups) {
        const db = await read(bytes(v.file).buffer, false);
        const state = v.password ? await open(db, v.password) : openPlain(db);
        const personal = state && await keyBytes(state, v.personal);
        ok(`a backup, password "${v.password}"`, personal && util.BytesToBase64(await crypt.hash.sha512_128(personal)) === v.personal);
        if (v.password) ok("...and not by another", await open(db, v.password + "x") === null && openPlain(db) === null);
    }
});
