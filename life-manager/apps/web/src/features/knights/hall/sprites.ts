/**
 * Image cache for the hall: loads the atlas / character sheets once and keeps crest-tinted copies
 * (knight cloth, banners) as offscreen canvases. Browser only; every getter returns `null` until the
 * image is ready and calls `onChange` when something new became drawable.
 */
import { tintCrestPixels } from '@hermes/ui';

type Source = HTMLImageElement | HTMLCanvasElement;

export class GuildSpriteStore {
  private images = new Map<string, HTMLImageElement | 'loading' | 'error'>();
  private tinted = new Map<string, HTMLCanvasElement | 'error'>();
  onChange: (() => void) | null = null;

  /** The decoded image, or null while it loads (or failed). */
  image(url: string): HTMLImageElement | null {
    const hit = this.images.get(url);
    if (hit instanceof HTMLImageElement) return hit;
    if (hit) return null;
    if (typeof Image === 'undefined') return null;
    this.images.set(url, 'loading');
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      this.images.set(url, img);
      this.onChange?.();
    };
    img.onerror = () => {
      this.images.set(url, 'error');
      // Whoever waits on it can switch to a fallback now.
      this.onChange?.();
    };
    img.src = url;
    return null;
  }

  /**
   * True when the image failed to load, or loaded at another size than `expected` (a gallery sheet
   * that isn't in the character layout): the caller then draws its placeholder instead.
   */
  broken(url: string, expected?: { w: number; h: number }): boolean {
    const hit = this.images.get(url);
    if (hit === 'error') return true;
    if (expected && hit instanceof HTMLImageElement) {
      return hit.naturalWidth !== expected.w || hit.naturalHeight !== expected.h;
    }
    return false;
  }

  /** The whole image with crest greys recoloured (null crest: the image itself). */
  tintedSheet(url: string, crest: string | null): Source | null {
    const img = this.image(url);
    if (!img || !crest) return img;
    return this.tint(`${url}|${crest}`, img, 0, 0, img.naturalWidth, img.naturalHeight, crest);
  }

  /** One rect of an image, tinted (banners). */
  tintedRect(url: string, rect: { x: number; y: number; w: number; h: number }, crest: string): Source | null {
    const img = this.image(url);
    if (!img) return null;
    return this.tint(`${url}|${rect.x},${rect.y},${rect.w},${rect.h}|${crest}`, img, rect.x, rect.y, rect.w, rect.h, crest);
  }

  private tint(key: string, img: HTMLImageElement, x: number, y: number, w: number, h: number, crest: string): Source | null {
    const hit = this.tinted.get(key);
    if (hit instanceof HTMLCanvasElement) return hit;
    if (hit === 'error') return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('no 2d context');
      ctx.drawImage(img, x, y, w, h, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h);
      tintCrestPixels(data.data, crest);
      ctx.putImageData(data, 0, 0);
      this.tinted.set(key, canvas);
      return canvas;
    } catch {
      this.tinted.set(key, 'error');
      return null;
    }
  }
}

/** A crest-tinted copy of an image as a data URL (cards, forge preview); null when unavailable. */
export function tintedImageDataUrl(img: HTMLImageElement, crest: string): string | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    tintCrestPixels(data.data, crest);
    ctx.putImageData(data, 0, 0);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}
