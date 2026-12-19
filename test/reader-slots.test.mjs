import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fillSlots, applySlots } from "../lib/team.mjs";
import { describeScenes, checkDescription } from "../lib/reader.mjs";
import { askOpenCode } from "../lib/agents/ask.mjs";

test("a text slot gets the words, escaped", () => {
  const html = '<section><h1 data-slot="title-s01">Placeholder</h1><p>keep</p></section>';
  const out = fillSlots(html, { "title-s01": { kind: "text", text: "Focus <now> & more" } });
  assert.match(out, /<h1 data-slot="title-s01">Focus &lt;now&gt; &amp; more<\/h1>/);
  assert.match(out, /<p>keep<\/p>/);
});

test("an image slot on an img replaces its source", () => {
  const html = '<section><img data-slot="photo-s01" src="" alt="your photo"></section>';
  const out = fillSlots(html, { "photo-s01": { kind: "image", src: "media/slot-photo-s01.png" } });
  assert.match(out, /<img data-slot="photo-s01" alt="your photo" src="media\/slot-photo-s01\.png">/);
  assert.equal((out.match(/src=/g) ?? []).length, 1);
});

test("an image slot on a div becomes its background, keeping its style", () => {
  const html = '<section><div data-slot="photo-s02" style="width:400px"></div></section>';
  const out = fillSlots(html, { "photo-s02": { kind: "image", src: "media/a.jpg" } });
  assert.match(out, /style="background-image:url\('media\/a\.jpg'\);[^"]*width:400px"/);
});

test("a slot the user did not answer, or a slot name that is not safe, is left alone", () => {
  const html = '<section><h1 data-slot="title-s01">Placeholder</h1></section>';
  assert.equal(fillSlots(html, {}), html);
  assert.equal(fillSlots(html, { "../x": { kind: "text", text: "no" } }), html);
});

test("applySlots copies the picture into the project and fills its slot", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "slots-"));
  try {
    await writeFile(path.join(dir, "index.html"), '<section><img data-slot="photo-s01" alt=""><h1 data-slot="t-s01">x</h1></section>');
    const pic = path.join(dir, "mine.JPG");
    await writeFile(pic, "not really a jpeg, but a file");
    const r = await applySlots({ dir, answers: { "photo-s01": { kind: "image", file: pic }, "t-s01": { kind: "text", text: "My idea" } } });
    assert.deepEqual(r.filled.sort(), ["photo-s01", "t-s01"]);
    const html = await readFile(path.join(dir, "index.html"), "utf8");
    assert.match(html, /src="media\/slot-photo-s01\.jpg"/);
    assert.match(html, />My idea</);
    assert.equal(await readFile(path.join(dir, "media", "slot-photo-s01.jpg"), "utf8"), "not really a jpeg, but a file");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the reader describes each part from its two stills, and retries a bad answer", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "reader-"));
  try {
    const blueprint = {
      scenes: [
        { id: "s01", frames: ["frames/a-start.jpg", "frames/a-end.jpg"] },
        { id: "s02", frames: ["frames/b-start.jpg", "frames/b-end.jpg"] },
      ],
    };
    const calls = [];
    const answers = [
      "I see a man",
      '{"texts":["is not his hook"],"elements":["hook drawing"],"motion":"the words slide in"}',
      "still not json",
      "still not json",
      "still not json",
    ];
    const ask = async (role, prompt, opts) => {
      calls.push({ role, prompt, images: opts.images });
      return answers.shift();
    };
    const r = await describeScenes({ blueprint, dir, ask });
    assert.equal(blueprint.scenes[0].texts[0], "is not his hook");
    assert.equal(blueprint.scenes[0].motion, "the words slide in");
    assert.equal(r.failed.length, 1);
    assert.equal(r.failed[0].id, "s02");
    assert.deepEqual(blueprint.scenes[1].texts, []);
    assert.equal(calls[0].images.length, 2);
    assert.ok(calls.every((c) => c.role === "reader"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a description with too many items is refused", () => {
  assert.ok(checkDescription({ texts: Array(13).fill("a"), elements: [], motion: "" }).length);
  assert.deepEqual(checkDescription({ texts: [], elements: ["x"], motion: "fades" }), []);
});

test("OpenCode gets the pictures before the message, and its text is collected", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "oc-"));
  try {
    const log = path.join(dir, "args.txt");
    const bin = path.join(dir, "fake-opencode");
    await writeFile(
      bin,
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${log}"\nprintf '%s\\n' '{"type":"text","part":{"text":"{\\"texts\\":[],"}}' '{"type":"text","part":{"text":"\\"elements\\":[],\\"motion\\":\\"\\"}"}}'\n`,
    );
    await chmod(bin, 0o755);
    const ask = askOpenCode({ bin, cwd: dir, models: { reader: "ollama/qwen2.5vl", default: "opencode/beam-free" } });
    const answer = await ask("reader", "Describe it", { images: ["/x/a.jpg", "/x/b.jpg"] });
    assert.equal(answer, '{"texts":[],"elements":[],"motion":""}');
    const args = (await readFile(log, "utf8")).trim().split("\n");
    assert.ok(args.includes("ollama/qwen2.5vl"));
    const dash = args.indexOf("--");
    assert.equal(args[dash + 1], "Describe it");
    assert.deepEqual(args.slice(args.indexOf("-f"), dash).filter((a) => a !== "-f"), ["/x/a.jpg", "/x/b.jpg"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an OpenCode error is reported, not an empty answer", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "oc-"));
  try {
    const bin = path.join(dir, "fake-opencode");
    await writeFile(bin, `#!/bin/sh\nprintf '%s\\n' '{"type":"error","error":{"data":{"message":"Proxy refused"}}}'\n`);
    await chmod(bin, 0o755);
    const ask = askOpenCode({ bin, cwd: dir });
    await assert.rejects(ask("planner", "hi"), /Proxy refused/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
