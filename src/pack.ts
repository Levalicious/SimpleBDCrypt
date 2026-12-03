
export const pack = {
    TryCompress: (buffer: ArrayBuffer): Promise<ArrayBuffer> => Promise.resolve().then(() => {
        let length = buffer.byteLength;
        if (length < 1600) return buffer;
        let bufferView = new DataView(buffer);
        let pixelCount = Math.ceil(length / 3);
        const maxSafePngWidth = 32767;
        let lines = Math.ceil(pixelCount / maxSafePngWidth);
        let width = Math.ceil(pixelCount / lines);
        let fullPixelCount = lines * width;
        let pixelBytes = new Uint8ClampedArray(fullPixelCount * 4);
        let pixels = new DataView(pixelBytes.buffer);
        let pixelMaxIndex = pixelCount - 1;
        let remainingBytes = length - pixelMaxIndex * 3;
        let i = pixelMaxIndex;
        while (i--) {
        let pixel = bufferView.getUint32(i * 3, true) | 0xff000000; //3 bytes per pixel, alpha is 255
        pixels.setUint32(i * 4, pixel, true);
        }
        if (remainingBytes === 3) {
        let pixel =
            bufferView.getUint16(length - 3, true) |
            (bufferView.getUint8(length - 1) << 16) |
            0xff000000;
        pixels.setUint32(pixelMaxIndex * 4, pixel, true);
        } else if (remainingBytes === 2) {
        let pixel = bufferView.getUint16(length - 2, true) | 0xff000000;
        pixels.setUint32(pixelMaxIndex * 4, pixel, true);
        } else if (remainingBytes === 1) {
        let pixel = bufferView.getUint8(length - 1) | 0xff000000;
        pixels.setUint32(pixelMaxIndex * 4, pixel, true);
        }
        let canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = lines;
        let ctx = canvas.getContext('2d');
        if (ctx === null) throw new Error("No canvas");
        ctx.putImageData(new ImageData(pixelBytes, width, lines), 0, 0);
        return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"))
            .then((blob) => blob ?? Promise.reject(new Error("Could not compress the message")))
            .then((blob) => blob.arrayBuffer())
            .then((result) => {
                const view = new DataView(result);
                view.setUint16(0, 0x5dc, false); //signature: 05 DC
                view.setUint32(2, length, true);
                return result;
            });
    }),
    /** The argument is left as it was: the signature is restored in a copy. */
    TryDecompress: (buffer: ArrayBuffer): Promise<ArrayBuffer> => {
      const packed = new DataView(buffer);
      if (buffer.byteLength < 6 || packed.getUint16(0, false) !== 0x5dc)
        return Promise.resolve(buffer);
      const length = packed.getUint32(2, true);
      const png = buffer.slice(0);
      const bufferView = new DataView(png);
      bufferView.setUint16(0, 0x8950, false);
      bufferView.setUint32(2, 0x4e470d0a, false); //restore original PNG signature

      return createImageBitmap(new Blob([png], { type: 'image/png' })).then((bitmap) => {
        let canvas = document.createElement('canvas');
        let ctx = canvas.getContext('2d');
        if (ctx === null) throw new Error("No canvas");
        let width = (canvas.width = bitmap.width);
        let height = (canvas.height = bitmap.height);
        ctx.drawImage(bitmap, 0, 0);
        let pxbuffer = ctx.getImageData(0, 0, width, height).data.buffer;
        let pxbufferView = new DataView(pxbuffer);
        let pixelCount = Math.ceil(length / 3);
        for (let i = 0; i < pixelCount; i++) {
          pxbufferView.setUint32(
            i * 3,
            pxbufferView.getUint32(i * 4, true),
            true
          );
        }
        return pxbuffer.slice(0, length);
      });
    },
};
