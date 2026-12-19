// The make page: pick a reference and write your idea, follow the progress, then answer the questions.
const TOKEN = document.querySelector('meta[name="lite-token"]').content;
const $ = (id) => document.getElementById(id);
const api = (path, body) =>
  fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "x-lite-token": TOKEN, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => {
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `The window answered ${r.status}.`);
    return j;
  });

let job = null;
let folderName = null;

function showJob(j) {
  job = j;
  $("progressCard").hidden = false;
  $("progressTitle").textContent = { running: "Making the video...", done: "Done", failed: "Not made", idle: "Progress" }[j.status] ?? "Progress";
  $("steps").innerHTML = (j.steps || []).map((s) => `<li>${escapeHtml(s)}</li>`).join("");
  $("status").textContent = j.status === "done" ? `Made in the folder "${j.result?.folder}".` : "";
  if (j.status === "failed") {
    $("status").className = "err";
    $("status").textContent = j.error || "It couldn't be made.";
  } else $("status").className = "ok";
  if (j.status === "done" || (j.status === "failed" && j.result?.folder)) showQuestions(j.result);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function showQuestions(result) {
  folderName = result?.folder ?? folderName;
  const qs = result?.questions ?? [];
  $("questionsCard").hidden = false;
  $("questions").innerHTML = qs.length
    ? qs
        .map(
          (q, i) => `<div class="q" data-id="${escapeHtml(q.id)}" data-kind="${escapeHtml(q.kind)}">
            <div>${escapeHtml(q.question)}</div>
            ${
              q.kind === "image"
                ? `<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-field="file" />`
                : `<input type="text" maxlength="300" placeholder="Your words" data-field="text" />`
            }
          </div>`,
        )
        .join("")
    : `<div class="ok">The video has no questions for you. Nothing else to fill in.</div>`;
  $("put").disabled = !qs.length;
  if (result?.readerFailed?.length) {
    $("questions").insertAdjacentHTML("afterbegin", `<div class="err">The reader couldn't describe these parts: ${escapeHtml(result.readerFailed.join(", "))}. Their motion may be plain.</div>`);
  }
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error("That picture couldn't be read."));
    r.readAsDataURL(file);
  });
}

$("go").addEventListener("click", async () => {
  $("err").textContent = "";
  const btn = $("go");
  btn.disabled = true;
  try {
    await api("/api/make", {
      reference: $("reference").value,
      idea: $("idea").value,
      name: $("name").value,
      candidates: Number($("candidates").value),
      voice: $("voice").value || null,
      translate: $("translate").value.trim() || null,
      writers: $("writers").value.split(",").map((m) => m.trim()).filter(Boolean),
    });
    showJob({ status: "running", steps: [], result: null });
  } catch (e) {
    $("err").textContent = e.message;
  } finally {
    btn.disabled = false;
  }
});

$("put").addEventListener("click", async () => {
  $("putStatus").textContent = "";
  const answers = {};
  for (const row of document.querySelectorAll("#questions .q")) {
    const id = row.dataset.id;
    if (row.dataset.kind === "image") {
      const file = row.querySelector('[data-field="file"]').files[0];
      if (file) answers[id] = { kind: "image", data: await readFile(file) };
    } else {
      const text = row.querySelector('[data-field="text"]').value.trim();
      if (text) answers[id] = { kind: "text", text };
    }
  }
  if (!Object.keys(answers).length) {
    $("putStatus").className = "err";
    $("putStatus").textContent = "Write or pick at least one answer.";
    return;
  }
  try {
    await api("/api/slots", { folder: folderName, answers });
    $("putStatus").className = "ok";
    $("putStatus").textContent = "Done. Open the window to see it, or the video is already in its folder.";
  } catch (e) {
    $("putStatus").className = "err";
    $("putStatus").textContent = e.message;
  }
});

async function init() {
  const state = await api("/api/state");
  $("folder").textContent = state.folder;
  const sel = $("reference");
  sel.innerHTML = state.videos.length
    ? state.videos.map((v) => `<option value="${escapeHtml(v.path)}">${escapeHtml(v.path)}</option>`).join("")
    : `<option value="">No video in this folder yet: put one here first</option>`;
  const audioish = state.videos.map((v) => v.path);
  $("voice").insertAdjacentHTML("beforeend", audioish.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join(""));
  if (state.make && state.make.status !== "idle") showJob(state.make);
  const es = new EventSource(`/api/events?t=${encodeURIComponent(TOKEN)}`);
  es.addEventListener("make", (e) => showJob(JSON.parse(e.data)));
  es.addEventListener("project", (e) => {
    const p = JSON.parse(e.data);
    sel.innerHTML = p.videos.map((v) => `<option value="${escapeHtml(v.path)}">${escapeHtml(v.path)}</option>`).join("") || sel.innerHTML;
  });
}
init().catch((e) => ($("err").textContent = e.message));
