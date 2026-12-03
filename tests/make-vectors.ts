/**
 * Makes vectors/encryption.json with the old plugin. The file is kept, so that
 * what could once be read stays readable; make it anew only to add to it.
 *   node tests/run.mjs --make-vectors
 */
import { create } from "../src/db";
import { usePage, wait } from "./lib/page";
import { joinOld, world } from "./lib/world";
declare const require: any, process: any;

usePage();
(async () => {
    const o = await joinOld("11", "22", world().wire, (await create("")).db);
    const u = o.old.utils, b64 = (x: ArrayBuffer | Uint8Array) => Buffer.from(new Uint8Array(x as ArrayBuffer)).toString("base64");
    const long = Array.from({ length: 1900 }, (_, i) => "the quick brown fox jumps "[(i * 7) % 26]).join("");
    const texts = ["hello", "ünï 👋 \n\n ```js\nx\n```", "a", "x".repeat(1599), "x".repeat(1600), "x".repeat(1601), "x".repeat(1602), long];
    const out: any = { madeBy: "SimpleDiscordCrypt 1.7.5.0", texts: [], names: [], hashes: [], passwords: [], secrets: [], backups: [] };
    for (const text of texts) {
        const raw = u.GetRandomBytes(32), key = await u.AesImportKey(raw);
        const body = u.ConcatBuffers([await u.Sha512_128(raw), await u.AesEncryptCompressString(key, text)]);
        out.texts.push({ key: b64(raw), text, message: u.PayloadEncode(body) + " `𝘚𝘪𝘮𝘱𝘭𝘦𝘋𝘪𝘴𝘤𝘰𝘳𝘥𝘊𝘳𝘺𝘱𝘵`" });
    }
    for (const name of ["a.txt", "ü.png", "SPOILER_p.webp", "noext"]) {
        const raw = u.GetRandomBytes(32);
        out.names.push({ key: b64(raw), name, encrypted: u.BytesToBase64url(await u.AesEncrypt(await u.AesImportKey(raw), u.StringToUtf8Bytes(name))) });
    }
    for (const text of ["", "a", "sésame", long]) out.hashes.push({ text, half: b64(await u.Sha512_128str(text)), full: b64(await u.Sha512_256str(text)) });
    for (let i = 0; i < 3; i++) {
        const mine = await u.DhGenerateKeys(), theirs = await u.DhGenerateKeys();
        out.secrets.push({
            private: b64(await u.DhExportPrivateKey(mine.privateKey)), public: b64(await u.DhExportPublicKey(theirs.publicKey)),
            secret: b64(await u.DhGetSecret(mine.privateKey, theirs.publicKey)),
        });
    }
    for (const password of ["", "pass", "sésame 👋"]) {
        const { db } = await create(password);
        const file = await u.TryCompress(new TextEncoder().encode(JSON.stringify({ ...db, pad: "y".repeat(3000) })).buffer);
        out.backups.push({ password, file: b64(file), personal: db.personalKeyHash });
    }
    require("fs").writeFileSync(process.env.TESTS + "/vectors/encryption.json", JSON.stringify(out, null, 1) + "\n");
    await wait(10);
    process.exit(0);
})();
