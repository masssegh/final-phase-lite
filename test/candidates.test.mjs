import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreFragment, writeScene } from "../lib/team.mjs";

const plan = { scenes: [{ id: "s01", texts: ["My big idea"], slots: [{ id: "photo-s01", kind: "image", question: "?" }] }] };
const scene = { id: "s01", duration: 3, motion: "slides in" };

test("a part that says the planned words, moves, and places its slot scores higher", () => {
  const planned = plan.scenes[0];
  const weak = "<section><p>something else</p></section>";
  const strong = '<section><h1 data-anim="slideUp">My big idea</h1><img data-slot="photo-s01" alt=""></section>';
  assert.ok(scoreFragment(strong, planned) > scoreFragment(weak, planned));
  assert.equal(scoreFragment(weak, { texts: [], slots: [] }), 0);
});

test("the best of several candidates is kept, and the others are only counted", async () => {
  const answers = [
    "<section><p>nothing useful</p></section>",
    '<section><h1 data-anim="slideUp">My big idea</h1><img data-slot="photo-s01" alt=""></section>',
    '<section><h2 data-anim="fadeIn">My big</h2></section>',
  ];
  const ask = async () => answers.shift();
  const r = await writeScene({ scene, plan, ask, candidates: 3 });
  assert.match(r.html, /data-anim="slideUp"/);
  assert.equal(r.valid, 3);
  assert.equal(r.candidates, 3);
});

test("a candidate that fails the checks is not chosen, even if it scores well", async () => {
  // The first answer scores high but has a script; every later answer is valid but plain.
  let calls = 0;
  const ask = async () => {
    calls += 1;
    return calls === 1
      ? '<section><h1 data-anim="slideUp">My big idea</h1><script>x()</script></section>'
      : "<section><p>plain</p></section>";
  };
  const r = await writeScene({ scene, plan, ask, candidates: 2 });
  assert.doesNotMatch(r.html, /<script/);
  assert.equal(r.html, "<section><p>plain</p></section>");
});

test("a model that fails to answer is a failed try, and the others still count", async () => {
  let calls = 0;
  const ask = async () => {
    calls += 1;
    if (calls === 1) throw new Error("Proxy refused");
    return "<section><p>My big idea</p></section>";
  };
  const r = await writeScene({ scene, plan, ask, candidates: 1 });
  assert.match(r.html, /My big idea/);
  assert.equal(calls, 2);
});

test("when every candidate fails, the part says why", async () => {
  const ask = async () => "<section><script>x()</script></section>";
  const r = await writeScene({ scene, plan, ask, candidates: 2 });
  assert.equal(r.html, undefined);
  assert.match(r.error, /writer s01/);
});

test("each try uses its own model, and the winner says which model wrote it", async () => {
  const seen = [];
  const ask = async (role, prompt, opts) => {
    seen.push(opts.model);
    return opts.model === "free/b"
      ? '<section><h1 data-anim="slideUp">My big idea</h1><img data-slot="photo-s01" alt=""></section>'
      : "<section><p>plain</p></section>";
  };
  const r = await writeScene({ scene, plan, ask, candidates: 2, writerModels: ["free/a", "free/b"] });
  assert.deepEqual(seen.sort(), ["free/a", "free/b"]);
  assert.equal(r.model, "free/b");
});
