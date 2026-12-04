export type Bytes = Uint8Array<ArrayBuffer>;
export type ByteSource = ArrayBuffer | Bytes;

export const util = {
    utf8encoder: new TextEncoder(),
    utf8decoder: new TextDecoder(),

    StringToUtf8Bytes: function (str: string): Bytes {
      return util.utf8encoder.encode(str);
    },
    Utf8BytesToString: function (buffer: ByteSource): string {
      return util.utf8decoder.decode(buffer);
    },

    BytesToBase64: (buffer: ByteSource): string =>
      btoa(String.fromCharCode(...new Uint8Array(buffer))),
    Base64ToBytes: (str: string): Bytes =>
      Uint8Array.from(atob(str), (c) => c.charCodeAt(0)),

    BytesToBase64url: function (buffer: ByteSource): string {
      return util.BytesToBase64(buffer)
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
    },
    Base64urlToBytes: function (str: string): Bytes {
      return util.Base64ToBytes(
        str.replace(/-/g, '+').replace(/_/g, '/')
      );
    },

    ConcatBuffers: (...buffers: ByteSource[]): Bytes => {
      let newLength = buffers.reduce((len, x) => len + x.byteLength, 0);
      let newBuffer = new Uint8Array(newLength);

      let currentOffset = 0;
      for (let buffer of buffers) {
        newBuffer.set(new Uint8Array(buffer), currentOffset);
        currentOffset += buffer.byteLength;
      }

      return newBuffer;
    },

    PayloadEncode: (buffer: ByteSource): string =>
      String.fromCharCode(
        ...Uint16Array.from(new Uint8Array(buffer), (b) => b + 0x2800)),
    PayloadDecode: (str: string): Bytes => {
      const bytes = new Uint8Array(str.length);
      for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) - 0x2800;
      return bytes;
    },
};