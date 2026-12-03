import { util, type ByteSource } from "./util";
import { pack } from "./pack";

export const crypt = {
    hash: {
      sha512: async (buffer: BufferSource) => await crypto.subtle.digest('SHA-512', buffer),
      sha512_128: async (buffer: BufferSource) =>
        (await crypto.subtle.digest('SHA-512', buffer)).slice(0, 16),
      sha512_128str: async function (str: string) {
        return await this.sha512_128(util.StringToUtf8Bytes(str));
      },
      sha512_256: async (buffer: BufferSource) =>
        (await crypto.subtle.digest('SHA-512', buffer)).slice(0, 32),
      sha512_256str: async function (str: string) {
        return await this.sha512_256(util.StringToUtf8Bytes(str));
      },
    },

    aes: {
      getRandomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
      getRandomUints: (n: number) => crypto.getRandomValues(new Uint32Array(n)),
      importKey: async (buffer: BufferSource) =>
        await crypto.subtle.importKey('raw', buffer, 'AES-CBC', false, [
          'encrypt',
          'decrypt',
        ]),
      encrypt: async function (key: CryptoKey, buffer: BufferSource) {
        let initializationVector = this.getRandomBytes(16);
        let encryptedBuffer = await crypto.subtle.encrypt(
          { name: 'AES-CBC', iv: initializationVector },
          key,
          buffer
        );
        return util.ConcatBuffers(initializationVector, encryptedBuffer);
      },
      decrypt: async function (key: CryptoKey, buffer: ByteSource) {
        let initializationVector = buffer.slice(0, 16);
        let encryptedBuffer = buffer.slice(16);
        return await crypto.subtle.decrypt(
          { name: 'AES-CBC', iv: initializationVector },
          key,
          encryptedBuffer
        );
      },
      encryptString: async function (key: CryptoKey, str: string) {
        let bytes = util.StringToUtf8Bytes(str);
        return await this.encrypt(key, bytes);
      },
      decryptString: async function (key: CryptoKey, buffer: ByteSource) {
        let bytes = await this.decrypt(key, buffer);
        return util.Utf8BytesToString(bytes);
      },
      encryptCompressString: async function (key: CryptoKey, str: string) {
        let buffer = await pack.TryCompress(
          util.StringToUtf8Bytes(str).buffer
        );
        return await this.encrypt(key, buffer);
      },
      decryptDecompressString: async function (key: CryptoKey, data: ByteSource) {
        let buffer = await pack.TryDecompress(
          await this.decrypt(key, data)
        );
        return util.Utf8BytesToString(buffer);
      },
    }
  };






