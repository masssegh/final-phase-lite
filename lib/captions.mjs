// Captions for the new video: the speech of a recording, written as timed lines (and, if asked, translated). The speech
// comes from a local open-source model (lib/whisper.py, faster-whisper); the translation is a model asked, one list at a
// time, and checked by code: the same number of lines must come back.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseJson, withRetries } from "./team.mjs";
export { captionTags } from "./audio.mjs";

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The speech of a media file as { language, segments: [{start, end, text}] }. */
export async function transcribe(file, { python = "python3", model = "small", language = "auto" } = {}) {
  const { stdout } = await run(python, [path.join(HERE, "whisper.py"), file, "--model", model, "--language", language], { maxBuffer: 64 * 1024 * 1024, timeout: 60 * 60 * 1000 });
  return JSON.parse(stdout);
}

/** The translation must give back exactly one line per line, in order. */
export function checkTranslation(list, n) {
  if (!Array.isArray(list)) return ["The answer must be a JSON list of strings."];
  if (list.length !== n) return [`You sent ${n} lines and got ${list.length} back. Send exactly ${n}.`];
  if (list.some((x) => typeof x !== "string" || x.length > 300)) return ["Each line must be a short string."];
  return [];
}

/** Translates caption lines with a model, keeping the timing (the caller keeps start and end). */
export async function translateLines({ lines, to, ask }) {
  const r = await withRetries(
    "translator",
    (feedback) =>
      ask(
        "translator",
        [
          `Translate these caption lines into ${to}. Keep the meaning short, as captions are read quickly. Keep names as they are.`,
          `Answer with JSON only: a list of exactly ${lines.length} strings, in the same order.`,
          JSON.stringify(lines),
          feedback,
        ].filter(Boolean).join("\n\n"),
      ).then(parseJson).catch((e) => ({ __error: e.message })),
    (x) => (x.__error ? [x.__error] : checkTranslation(x, lines.length)),
  );
  if (!r.ok) return { error: r.error };
  return { lines: r.value };
}

/** Captions for a whole video: transcribe, translate if asked, and return the elements to put in the composition. */
export async function captionsFor({ file, to = null, ask = null, transcriber = transcribe, options = {} }) {
  const speech = await transcriber(file, options);
  let segments = speech.segments ?? [];
  if (!segments.length) return { segments: [], language: speech.language, note: "No speech was found." };
  if (to) {
    if (!ask) throw new Error("Translating needs a model to ask.");
    const t = await translateLines({ lines: segments.map((s) => s.text), to, ask });
    if (t.error) return { segments, language: speech.language, note: `Not translated: ${t.error}` };
    segments = segments.map((s, i) => ({ ...s, text: t.lines[i] }));
  }
  return { segments, language: speech.language, note: null };
}
