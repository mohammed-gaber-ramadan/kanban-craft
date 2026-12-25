// Pictures for workspace logos, prepared in the browser: a template drawn as a
// PNG, or an uploaded picture checked and, where needed, fitted to the size
// the sidebar uses. Nothing here talks to the server.

/** The server's limit for a logo. */
export const LOGO_MAX_BYTES = 256 * 1024;
/** Sharp in every place a logo is shown, and small. */
export const LOGO_SIZE = 256;
/** Smaller pictures look blurred on sharp screens. */
export const LOGO_MIN_SIZE = 64;
export const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
/** A picture larger than this isn't opened at all. */
export const PICTURE_MAX_BYTES = 20 * 1024 * 1024;

/** Readable text colour on a background (same rule as the server). */
export function onColor(hex: string) {
  const ch = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
  const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  return contrast(l, 1) >= contrast(l, 0.0057) ? "#ffffff" : "#111111";
}

export interface Picture {
  type: string;
  bytes: number;
  width: number;
  height: number;
}

/** Whether a picture has to be redrawn as a small square to be a good logo. */
export function needsFitting({ bytes, width, height }: Picture) {
  const square = Math.abs(width - height) <= Math.max(width, height) * 0.02;
  return bytes > LOGO_MAX_BYTES || !square || Math.max(width, height) > 1024;
}

/** Where a picture lands in the square: whole, centred, never enlarged past it. */
export function fitInto(width: number, height: number, size = LOGO_SIZE) {
  const scale = Math.min(size / width, size / height);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  return { x: Math.floor((size - w) / 2), y: Math.floor((size - h) / 2), w, h };
}

function load(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("unreadable"));
    img.src = url;
  });
}

async function draw(url: string): Promise<Blob> {
  const img = await load(url);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = LOGO_SIZE;
  const at = fitInto(img.naturalWidth, img.naturalHeight);
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, at.x, at.y, at.w, at.h);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("unreadable"))), "image/png"));
}

/** A template: a line icon (24 × 24, as drawn on the page) on a coloured square. */
export function templatePng(icon: SVGSVGElement, colour: string): Promise<Blob> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${LOGO_SIZE}" height="${LOGO_SIZE}" viewBox="0 0 256 256"><rect width="256" height="256" fill="${colour}"/><g transform="translate(50 50) scale(6.5)" fill="none" stroke="${onColor(colour)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon.innerHTML}</g></svg>`;
  return draw(`data:image/svg+xml,${encodeURIComponent(svg)}`);
}

export interface Prepared {
  logo: Blob;
  picture: Picture;
  fitted: boolean;
}

/** Checks an uploaded file and fits it when needed. Rejects with "type", "big" or "unreadable". */
export async function prepareUpload(file: File): Promise<Prepared> {
  if (!(LOGO_TYPES as readonly string[]).includes(file.type)) throw new Error("type");
  if (file.size > PICTURE_MAX_BYTES) throw new Error("big");
  const url = URL.createObjectURL(file);
  try {
    const img = await load(url);
    const picture = { type: file.type, bytes: file.size, width: img.naturalWidth, height: img.naturalHeight };
    const fitted = needsFitting(picture);
    return { logo: fitted ? await draw(url) : file, picture, fitted };
  } finally {
    URL.revokeObjectURL(url);
  }
}
