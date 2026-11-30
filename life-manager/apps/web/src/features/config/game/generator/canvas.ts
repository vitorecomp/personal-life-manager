/**
 * The only part of the generator that touches the DOM image stack (Image, canvas, Blob URLs).
 * Everything else works on `RgbaImage`s; component tests replace this module with a mock
 * because jsdom has no 2D canvas.
 */
import { bytesToBase64 } from '../sheetFile';
import type { RgbaImage } from './pixelate';

/** Long side the pipeline works at (the result is 32 px; more only costs time). */
export const WORK_MAX_SIDE = 512;
/** Long side of an image sent back to the generator (keeps the JSON body well under 2 MB). */
export const UPLOAD_MAX_SIDE = 768;

function newCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('This browser cannot draw on a canvas.');
  return { canvas, ctx };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('The image could not be decoded.'));
    img.src = src;
  });
}

function scaledSize(w: number, h: number, maxSide: number): { w: number; h: number } {
  const k = Math.min(1, maxSide / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

async function drawScaled(dataUrl: string, maxSide: number) {
  const img = await loadImage(dataUrl);
  const size = scaledSize(img.naturalWidth || img.width, img.naturalHeight || img.height, maxSide);
  const { canvas, ctx } = newCanvas(size.w, size.h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, size.w, size.h);
  return { canvas, ctx, size };
}

/** A PNG / JPEG (as a data URL) decoded to RGBA, shrunk to `maxSide` on its long side. */
export async function decodeImage(dataUrl: string, maxSide = WORK_MAX_SIDE): Promise<RgbaImage> {
  const { ctx, size } = await drawScaled(dataUrl, maxSide);
  const data = ctx.getImageData(0, 0, size.w, size.h);
  return { width: size.w, height: size.h, data: data.data };
}

/** Re-encode any decodable image as a PNG no larger than `maxSide` (base64, no `data:` prefix). */
export async function toPngBase64(dataUrl: string, maxSide = UPLOAD_MAX_SIDE): Promise<string> {
  const { canvas } = await drawScaled(dataUrl, maxSide);
  return bytesToBase64(await canvasPng(canvas));
}

function canvasPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('The browser could not encode the PNG.'));
        return;
      }
      blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), reject);
    }, 'image/png');
  });
}

function rgbaCanvas(img: RgbaImage): HTMLCanvasElement {
  const { canvas, ctx } = newCanvas(img.width, img.height);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return canvas;
}

/** RGBA → PNG bytes (`canvas.toBlob`). */
export function encodePng(img: RgbaImage): Promise<Uint8Array> {
  return canvasPng(rgbaCanvas(img));
}

/** RGBA → `data:image/png` URL, for small previews. */
export function rgbaToDataUrl(img: RgbaImage): string {
  return rgbaCanvas(img).toDataURL('image/png');
}

/** PNG bytes → a `blob:` URL (revoke it with `URL.revokeObjectURL`). */
export function pngBlobUrl(bytes: Uint8Array): string {
  return URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/png' }));
}

export function revokeBlobUrl(url: string | null | undefined): void {
  if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
}
