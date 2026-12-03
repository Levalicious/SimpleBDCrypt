import { util, type Bytes, type ByteSource } from "./util";
import { pack } from "./pack";

const P521 = { name: "ECDH", namedCurve: "P-521" };
const subtle = crypto.subtle;

const hash = {
    sha512: (buffer: BufferSource): Promise<ArrayBuffer> => subtle.digest("SHA-512", buffer),
    sha512_128: (buffer: BufferSource): Promise<ArrayBuffer> =>
        hash.sha512(buffer).then((h) => h.slice(0, 16)),
    sha512_128str: (str: string): Promise<ArrayBuffer> =>
        hash.sha512_128(util.StringToUtf8Bytes(str)),
    sha512_256: (buffer: BufferSource): Promise<ArrayBuffer> =>
        hash.sha512(buffer).then((h) => h.slice(0, 32)),
    sha512_256str: (str: string): Promise<ArrayBuffer> =>
        hash.sha512_256(util.StringToUtf8Bytes(str)),
};

const aes = {
    getRandomBytes: (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n)),
    getRandomUints: (n: number) => crypto.getRandomValues(new Uint32Array(n)),
    importKey: (buffer: BufferSource): Promise<CryptoKey> =>
        subtle.importKey("raw", buffer, "AES-CBC", false, ["encrypt", "decrypt"]),
    encrypt: (key: CryptoKey, buffer: BufferSource): Promise<Bytes> => {
        const iv = aes.getRandomBytes(16);
        return subtle.encrypt({ name: "AES-CBC", iv }, key, buffer)
            .then((encrypted) => util.ConcatBuffers(iv, encrypted));
    },
    decrypt: (key: CryptoKey, buffer: ByteSource): Promise<ArrayBuffer> =>
        subtle.decrypt({ name: "AES-CBC", iv: buffer.slice(0, 16) }, key, buffer.slice(16)),
    encryptString: (key: CryptoKey, str: string): Promise<Bytes> =>
        aes.encrypt(key, util.StringToUtf8Bytes(str)),
    decryptString: (key: CryptoKey, buffer: ByteSource): Promise<string> =>
        aes.decrypt(key, buffer).then((bytes) => util.Utf8BytesToString(bytes)),
    encryptCompressString: (key: CryptoKey, str: string): Promise<Bytes> =>
        pack.TryCompress(util.StringToUtf8Bytes(str).buffer)
            .then((buffer) => aes.encrypt(key, buffer)),
    decryptDecompressString: (key: CryptoKey, data: ByteSource): Promise<string> =>
        aes.decrypt(key, data)
            .then(pack.TryDecompress)
            .then((bytes) => util.Utf8BytesToString(bytes)),
};

const dh = {
    generateKeys: (): Promise<CryptoKeyPair> =>
        subtle.generateKey(P521, true, ["deriveBits"]),
    importPublicKey: (buffer: BufferSource): Promise<CryptoKey> =>
        subtle.importKey("raw", buffer, P521, false, []),
    importPrivateKey: (buffer: BufferSource): Promise<CryptoKey> =>
        subtle.importKey("pkcs8", buffer, P521, false, ["deriveBits"]),
    importPrivateKeyFallback: (buffer: ByteSource): Promise<CryptoKey> =>
        Promise.resolve(buffer)
            .then((b) => JSON.parse(util.Utf8BytesToString(b)))
            .then((jwk) => subtle.importKey("jwk", jwk, P521, false, ["deriveBits"])),
    exportPublicKey: (key: CryptoKey): Promise<ArrayBuffer> => subtle.exportKey("raw", key),
    exportPrivateKey: (key: CryptoKey): Promise<ArrayBuffer> => subtle.exportKey("pkcs8", key),
    exportPrivateKeyFallback: (key: CryptoKey): Promise<Bytes> =>
        subtle.exportKey("jwk", key).then((jwk) => util.StringToUtf8Bytes(JSON.stringify(jwk))),
    getSecret: (privateKey: CryptoKey, publicKey: CryptoKey): Promise<ArrayBuffer> =>
        subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256),
};

const crypt = { hash, aes, dh };
export default crypt;
