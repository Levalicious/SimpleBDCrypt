/** The parts of a web page that Node lacks. */
declare const require: any;
const napi = require("@napi-rs/canvas");
export const { JSDOM } = require("jsdom");

export const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export const fakeCanvas = (): any => {
    let made: any = null;
    const canvas: any = {
        width: 0, height: 0, style: {}, addEventListener() {},
        getContext: () => {
            const real = () => {
                if (!made || made.width !== canvas.width || made.height !== canvas.height)
                    made = napi.createCanvas(canvas.width, canvas.height);
                return made.getContext("2d");
            };
            return {
                putImageData: (image: any, x: number, y: number) =>
                    real().putImageData(new napi.ImageData(new Uint8ClampedArray(image.data), image.width, image.height), x, y),
                drawImage: (bitmap: any, x: number, y: number) => real().drawImage(bitmap.image, x, y),
                getImageData: (...area: number[]) => ({ data: new Uint8ClampedArray(real().getImageData(...area).data) }),
            };
        },
        toBlob: (done: (blob: Blob) => void, type: string) => {
            const png = made.toBuffer("image/png");
            setTimeout(() => done(new Blob([png], { type })), 1);
        },
    };
    return canvas;
};

export class FakeImageData { constructor(public data: any, public width: number, public height: number) {} }

export const bitmapOf = async (blob: Blob): Promise<any> => {
    const image = await napi.loadImage(Buffer.from(await blob.arrayBuffer()));
    return { image, width: image.width, height: image.height };
};

/** Enough of a page for the plugin's own code to run without one. */
export const usePage = (): void => {
    Object.assign(globalThis, {
        document: { createElement: () => fakeCanvas() }, createImageBitmap: bitmapOf, ImageData: FakeImageData,
    });
};
