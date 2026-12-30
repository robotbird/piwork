/**
 * Raster image signature detection shared by every host-side image path
 * (project sources, image_gen inputs and outputs). Byte-level checks only:
 * never trust a declared MIME type or a file extension for provider input.
 */

export type RasterImageMime =
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "image/gif";

const EXTENSIONS: Record<RasterImageMime, string> = {
  "image/gif": ".gif",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

/** Formats image_gen accepts as references and delivers as outputs. */
export const EDITABLE_IMAGE_MIMES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
];

export function detectImageMime(bytes: Uint8Array): RasterImageMime | null {
  const b = Buffer.from(bytes);
  if (
    b.length >= 8 &&
    b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    return "image/png";
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    b.length >= 6 &&
    ["GIF87a", "GIF89a"].includes(b.subarray(0, 6).toString("ascii"))
  ) {
    return "image/gif";
  }
  if (
    b.length >= 12 &&
    b.subarray(0, 4).toString("ascii") === "RIFF" &&
    b.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

export function extensionForImageMime(mime: RasterImageMime): string {
  return EXTENSIONS[mime];
}

/** Maps a declared MIME type to a file extension for known raster images. */
export function imageMimeFromContentType(
  contentType: string | null | undefined
): RasterImageMime | null {
  const mime = contentType?.split(";")[0]?.trim().toLowerCase();
  return mime && mime in EXTENSIONS ? (mime as RasterImageMime) : null;
}
