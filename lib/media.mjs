// Video work done with FFmpeg and FFprobe, the programs you install with FFmpeg: reading a video's facts, finding its
// silences, and cutting it down to the parts worth keeping. Nothing here touches the original file.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const BIG = 64 * 1024 * 1024;

/** The facts of a video file: length, picture size, frame rate, and whether it has picture and sound. */
export async function probe(file, { ffprobe = "ffprobe" } = {}) {
  const { stdout } = await run(ffprobe, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { maxBuffer: BIG });
  const info = JSON.parse(stdout);
  const v = info.streams?.find((s) => s.codec_type === "video");
  const a = info.streams?.find((s) => s.codec_type === "audio");
  const [num, den] = String(v?.avg_frame_rate ?? "0/0").split("/").map(Number);
  const fps = den ? Math.round((num / den) * 100) / 100 : 0;
  return {
    duration: Number(info.format?.duration) || Number(v?.duration) || 0,
    width: v?.width ?? null,
    height: v?.height ?? null,
    fps: fps || null,
    codec: v?.codec_name ?? null,
    hasVideo: !!v,
    hasAudio: !!a,
  };
}

/**
 * The stretches of silence in a video's sound, in seconds. A stretch still open at the end runs to the end.
 * A video without sound has none.
 */
export async function findSilences(file, { noiseDb = -35, minSilence = 0.5, duration = null, ffmpeg = "ffmpeg" } = {}) {
  const { stderr } = await run(
    ffmpeg,
    ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", `silencedetect=noise=${noiseDb}dB:d=${minSilence}`, "-f", "null", "-"],
    { maxBuffer: BIG },
  );
  const starts = [...String(stderr).matchAll(/silence_start: (-?[\d.]+)/g)].map((m) => Math.max(0, Number(m[1])));
  const ends = [...String(stderr).matchAll(/silence_end: (-?[\d.]+)/g)].map((m) => Number(m[1]));
  const out = [];
  starts.forEach((start, i) => {
    const end = ends[i] ?? duration ?? start;
    if (end > start) out.push({ start, end });
  });
  return out;
}

/**
 * The parts to keep: everything except the silences, shortened by `pad` on each side so a cut keeps a breath of
 * silence around the words. Parts shorter than `minKeep` seconds are dropped (a cough, a click).
 */
export function keepSegments(duration, silences, { pad = 0.12, minKeep = 0.25 } = {}) {
  const cuts = silences
    .map((s) => ({ start: Math.max(0, s.start + pad), end: Math.min(duration, s.end - pad) }))
    .filter((c) => c.end > c.start)
    .sort((a, b) => a.start - b.start);
  const keep = [];
  let cursor = 0;
  for (const c of cuts) {
    if (c.start > cursor) keep.push({ start: cursor, end: c.start });
    cursor = Math.max(cursor, c.end);
  }
  if (cursor < duration) keep.push({ start: cursor, end: duration });
  return keep.filter((s) => s.end - s.start >= minKeep);
}

/** Joins the kept parts of a video into one new file. Re-encoded, so every cut lands on the exact frame. */
export async function cutSegments(file, segments, out, { hasAudio = true, ffmpeg = "ffmpeg" } = {}) {
  if (!segments.length) throw new Error("Nothing left to keep: the whole video is silence.");
  const f = (n) => Number(n).toFixed(3);
  const parts = [];
  const pads = [];
  segments.forEach((s, i) => {
    parts.push(`[0:v]trim=start=${f(s.start)}:end=${f(s.end)},setpts=PTS-STARTPTS[v${i}]`);
    if (hasAudio) parts.push(`[0:a]atrim=start=${f(s.start)}:end=${f(s.end)},asetpts=PTS-STARTPTS[a${i}]`);
    pads.push(`[v${i}]${hasAudio ? `[a${i}]` : ""}`);
  });
  parts.push(`${pads.join("")}concat=n=${segments.length}:v=1:a=${hasAudio ? 1 : 0}[outv]${hasAudio ? "[outa]" : ""}`);
  const args = ["-y", "-hide_banner", "-i", file, "-filter_complex", parts.join(";"), "-map", "[outv]"];
  if (hasAudio) args.push("-map", "[outa]", "-c:a", "aac", "-b:a", "192k");
  args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", out);
  await run(ffmpeg, args, { maxBuffer: BIG });
  return out;
}
