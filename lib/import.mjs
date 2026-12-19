// Turns a raw video into a project the window can play and the AI can edit: a folder with the original (never
// touched), an optional smart-cut copy with the silences taken out, and an index.html HyperFrames composition that
// plays it. Run it on its own, or the window calls importVideo() when you give it a file.
//
//   node lib/import.mjs <video file> <your video folder> [--name my-clip] [--smart-cut]
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { probe, findSilences, keepSegments, cutSegments } from "./media.mjs";

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** A folder name from a title: letters, digits and dashes only. */
export function slugify(name) {
  const s = String(name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return s || "video";
}

/** The HyperFrames composition that plays one video file, at its own size, length and frame rate. */
export function compositionHtml({ title, src, width, height, duration, fps, hasAudio = false }) {
  const W = width ?? 1920;
  const H = height ?? 1080;
  const D = Number(duration.toFixed(3));
  const F = fps ?? 30;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
  html, body { margin: 0; background: #000; }
  #root { position: relative; width: ${W}px; height: ${H}px; overflow: hidden; background: #000; }
  #clip { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-no-timeline data-start="0" data-duration="${D}" data-width="${W}" data-height="${H}" data-fps="${F}">
  <video id="clip" src="${escapeHtml(src)}" data-start="0" data-duration="${D}" data-track-index="0" ${hasAudio ? 'data-has-audio="true"' : "muted"} playsinline></video>
</div>
<script>
  window.__timelines = window.__timelines || {};
</script>
</body>
</html>
`;
}

/**
 * Makes a project folder `<root>/<name>/` from one video.
 * Returns what was done, so the window (or you) can say how much was cut.
 */
export async function importVideo({ root, file, name, smartCut = false, options = {} }) {
  const src = path.resolve(file);
  const st = await stat(src).catch(() => null);
  if (!st?.isFile()) throw new Error(`No video at ${src}.`);
  let info;
  try {
    info = await probe(src, options);
  } catch (e) {
    if (e.code === "ENOENT") throw new Error("FFmpeg isn't installed: ffmpeg and ffprobe must be on the PATH.");
    throw new Error(`That file couldn't be read as a video (${e.message.split("\n")[0]}).`);
  }
  if (!info.hasVideo || !info.duration) throw new Error("That file has no picture to edit.");

  const title = name?.trim() || path.basename(src, path.extname(src));
  const dir = path.join(root, slugify(title));
  if (existsSync(dir)) throw new Error(`A folder named ${path.basename(dir)} is already in this video folder. Choose another name.`);
  const mediaDir = path.join(dir, "media");
  await mkdir(mediaDir, { recursive: true });

  // The original is copied, never changed. The composition plays the copy the user will see.
  const originalName = `original${path.extname(src).toLowerCase() || ".mp4"}`;
  await copyFile(src, path.join(mediaDir, originalName));
  let playName = originalName;
  let duration = info.duration;
  const report = { original: info.duration, duration, removed: 0, cuts: 0, smartCut: false };

  if (smartCut && info.hasAudio) {
    const silences = await findSilences(src, { duration: info.duration, ...options });
    const keep = keepSegments(info.duration, silences);
    const kept = keep.reduce((t, s) => t + (s.end - s.start), 0);
    // Only cut when there is something to take out; a video that is all speech stays as it is.
    if (silences.length && kept < info.duration - 0.05) {
      await cutSegments(path.join(mediaDir, originalName), keep, path.join(mediaDir, "cut.mp4"), { hasAudio: true, ...options });
      const r3 = (n) => Math.round(n * 1000) / 1000;
      playName = "cut.mp4";
      duration = r3(kept);
      report.smartCut = true;
      report.cuts = keep.length - 1;
      report.duration = duration;
      report.removed = r3(info.duration - kept);
    }
  }

  const plays = await probe(path.join(mediaDir, playName), options).catch(() => info);
  const html = compositionHtml({
    title,
    src: `media/${playName}`,
    width: plays.width ?? info.width,
    height: plays.height ?? info.height,
    duration: plays.duration || duration,
    fps: plays.fps ?? info.fps,
    hasAudio: plays.hasAudio,
  });
  await writeFile(path.join(dir, "index.html"), html);
  await writeFile(
    path.join(dir, "import.json"),
    JSON.stringify({ title, original: originalName, plays: playName, report, importedAt: new Date().toISOString() }, null, 2) + "\n",
  );
  return { dir, folder: path.basename(dir), playName, ...report };
}

// ---- command line ----
const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const argv = process.argv.slice(2);
  const val = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const rest = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--name");
  const [file, rootArg] = rest;
  if (!file || !rootArg) {
    console.error('Usage: node lib/import.mjs <video file> <your video folder> [--name my-clip] [--smart-cut]');
    process.exit(1);
  }
  try {
    const r = await importVideo({ root: path.resolve(rootArg), file, name: val("--name"), smartCut: argv.includes("--smart-cut") });
    const left = r.smartCut ? ` Cut ${r.removed.toFixed(1)} s of silence in ${r.cuts + 1} parts.` : "";
    console.log(`Made ${r.folder}/index.html from ${path.basename(file)}.${left}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
