// The look of the reference, as colours: its background, its text colour and its accent colour. Only the palette is
// taken, never the pictures, the people or the words, so nothing of the reference's own images is reused.
//
// The colours are read from small copies of the stills (FFmpeg decodes them to raw pixels), counted in 16 steps per
// channel, and the common ones are kept.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const SIDE = 48;

const hex = (r, g, b) => "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
const lum = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const sat = (r, g, b) => {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
};

/** The pixels of one picture as [r, g, b] triples, at a small size. */
export async function pixelsOf(file, { ffmpeg = "ffmpeg" } = {}) {
  const { stdout } = await run(
    ffmpeg,
    ["-v", "error", "-i", file, "-vf", `scale=${SIDE}:${SIDE}:force_original_aspect_ratio=increase,crop=${SIDE}:${SIDE}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { encoding: "buffer", maxBuffer: 16 * 1024 * 1024 },
  );
  const buf = Buffer.from(stdout);
  const out = [];
  for (let i = 0; i + 2 < buf.length; i += 3) out.push([buf[i], buf[i + 1], buf[i + 2]]);
  return out;
}

/** Counts the colours of many pictures together and names the background, the text colour and the accent. */
export function paletteFromPixels(pixels) {
  if (!pixels.length) return null;
  // 16 steps per channel: close shades count as one colour.
  const buckets = new Map();
  for (const [r, g, b] of pixels) {
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const cur = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    cur.n += 1;
    cur.r += r;
    cur.g += g;
    cur.b += b;
    buckets.set(key, cur);
  }
  const colors = [...buckets.values()]
    .filter((c) => c.n >= pixels.length * 0.01)
    .map((c) => ({ share: c.n / pixels.length, r: c.r / c.n, g: c.g / c.n, b: c.b / c.n }))
    .sort((a, b) => b.share - a.share);
  if (!colors.length) return null;
  const background = colors[0];
  const bgLum = lum(background.r, background.g, background.b);
  // The text colour: the common colour that differs most in brightness from the background.
  const foreground = colors.slice(1).sort((a, b) => Math.abs(lum(b.r, b.g, b.b) - bgLum) - Math.abs(lum(a.r, a.g, a.b) - bgLum))[0] ?? (bgLum < 128 ? { r: 255, g: 255, b: 255 } : { r: 0, g: 0, b: 0 });
  // The accent: the most saturated common colour that is not the background or the text colour.
  const accent =
    colors
      .slice(1)
      .filter((c) => c !== foreground && sat(c.r, c.g, c.b) > 0.45 && c.share > 0.005)
      .sort((a, b) => sat(b.r, b.g, b.b) - sat(a.r, a.g, a.b))[0] ?? foreground;
  return {
    background: hex(background.r, background.g, background.b),
    foreground: hex(foreground.r, foreground.g, foreground.b),
    accent: hex(accent.r, accent.g, accent.b),
    dark: bgLum < 128,
  };
}

/** The palette of a set of stills (the reference's parts). */
export async function paletteOfFiles(files, options = {}) {
  const all = [];
  for (const f of files) all.push(...(await pixelsOf(f, options)));
  return paletteFromPixels(all);
}

/** The colours the new video may use, as CSS variables. A reference with no readable colours gets a plain default. */
export const DEFAULT_PALETTE = { background: "#000000", foreground: "#ffffff", accent: "#ff3b30", dark: true };
