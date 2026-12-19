// The reader: looks at the two stills of each part of the reference (its start and its end) and writes down what is
// on screen: the words, the drawn or photographed things, and how they move. It needs a model that can see pictures
// (OpenCode marks them "sees pictures"). Its answers are checked by code like every other role's.
import path from "node:path";
import { parseJson, withRetries } from "./team.mjs";

/** The reader's answer: short lists of words and things, and one line on the motion. */
export function checkDescription(d) {
  const errors = [];
  if (!d || typeof d !== "object") return ["The answer needs to be a JSON object."];
  for (const key of ["texts", "elements"]) {
    if (!Array.isArray(d[key]) || d[key].length > 12 || d[key].some((x) => typeof x !== "string" || x.length > 120)) {
      errors.push(`"${key}" must be a list of up to 12 short strings.`);
    }
  }
  if (typeof d.motion !== "string" || d.motion.length > 300) errors.push('"motion" must be one line of text.');
  return errors;
}

/**
 * Fills texts, elements and motion for every part of the blueprint. A part the reader can't describe keeps empty
 * lists and says so, rather than inventing what it sees. Returns the blueprint and the parts that failed.
 */
export async function describeScenes({ blueprint, dir, ask }) {
  const failed = [];
  for (const scene of blueprint.scenes) {
    const images = (scene.frames ?? []).map((f) => path.join(dir, f));
    const r = await withRetries(
      `reader ${scene.id}`,
      (feedback) =>
        ask(
          "reader",
          [
            "These two pictures are the start and the end of one part of a short vertical video.",
            "List the words on screen exactly as written, in the order they appear. Describe the drawn or photographed things in a few words each (say 'photo of a person', never a name). Say how the things move in one line.",
            'Answer with JSON only: {"texts":["..."],"elements":["..."],"motion":"..."}',
            feedback,
          ].filter(Boolean).join("\n\n"),
          { images },
        ).then(parseJson).catch((e) => ({ __error: e.message })),
      (d) => (d.__error ? [d.__error] : checkDescription(d)),
    );
    if (r.ok) {
      scene.texts = r.value.texts;
      scene.elements = r.value.elements;
      scene.motion = r.value.motion;
    } else {
      failed.push({ id: scene.id, error: r.error });
      scene.texts = [];
      scene.elements = [];
      scene.motion = "";
    }
  }
  return { blueprint, failed };
}
