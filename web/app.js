import { heGroup, heLabel, heParam, heHelp, heNote, heRefKind, heStatus, heOption } from "/he.js";
const $ = (s) => document.querySelector(s);
let assistBrief = null; // the owner's own text behind an assistant-written prompt (see the prompt assistant below)
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const usd = (n) => `$${(n ?? 0).toFixed(n < 1 ? 3 : 2)}`;
const CONFIRM_ABOVE_USD = 20;

const state = { models: [], model: null, refs: [], values: {}, estimate: null, jobs: [], tab: "queue", budget: null };

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { "X-Studio": "1", ...(opts.body && !(opts.body instanceof Blob) ? { "Content-Type": "application/json" } : {}), ...opts.headers },
    body: opts.body && !(opts.body instanceof Blob) && typeof opts.body !== "string" ? JSON.stringify(opts.body) : opts.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// Starts background work and waits for it, reporting the percentage done. A dropped poll is retried.
async function runTask(path, body, onPercent) {
  const first = await api(path, { method: "POST", body });
  if (!first.task) return first; // a server not restarted yet still answers with the result itself
  const { task } = first;
  for (let misses = 0; ; ) {
    await new Promise((r) => setTimeout(r, 1000));
    let t;
    try { t = await api(`/api/tasks/${task}`); misses = 0; } catch (e) { if (++misses < 10) continue; throw e; }
    if (t.status === "error") throw new Error(t.error);
    if (t.status === "done") return t.result;
    if (t.total) onPercent(Math.floor((t.done / t.total) * 100));
  }
}

// ---------------- top bar ----------------

function renderBudget(b) {
  state.budget = b;
  const cap = b.cap;
  $("#spendText").innerHTML = cap == null
    ? `${b.month}: <b>${usd(b.spent)}</b> הוצאה · <span class="warn" style="color:var(--warn)">לא נקבעה תקרה</span>`
    : `${b.month}: <b>${usd(b.spent)}</b> מתוך תקרה של ${usd(cap)}`;
  const pct = cap ? Math.min(100, (b.spent / cap) * 100) : 0;
  $("#spendBar").style.width = `${pct}%`;
  $("#spendBar").style.background = pct > 90 ? "var(--bad)" : pct > 70 ? "var(--warn)" : "var(--good)";
}

$("#capBtn").onclick = async () => {
  const v = prompt("תקרת הוצאה חודשית בדולרים (גבול קשיח — היצירה נעצרת כשמגיעים אליו):", state.budget?.cap ?? 500);
  if (v == null) return;
  try {
    renderBudget(await api("/api/settings", { method: "POST", body: { monthly_cap_usd: Number(v) } }));
    refreshEstimate();
  } catch (e) { alert(e.message); }
};

// Provider chips: key status, live balance where the provider reports it, and a top-up link.
const LOW_BALANCE_USD = 3;
function renderBalances(list) {
  const byProvider = Object.fromEntries(list.map((b) => [b.provider, b]));
  const chips = [["fal", "fal"], ["modelark", "ModelArk"], ["evolink", "EvoLink"], ["dashscope", "Alibaba"], ["gemini", "Google"], ["bfl", "BFL"]]
    .filter(([id]) => !["evolink", "dashscope", "gemini", "bfl"].includes(id) || state.keys[id])
    .map(([id, label]) => {
      if (!state.keys[id]) return `<span class="badge missing" title="הוסיפי מפתח ל-${esc(state.envFile)} (לא צריך הפעלה מחדש)">${label} ✗</span>`;
      const b = byProvider[id];
      if (!b) return `<span class="badge ok">${label} ✓</span>`;
      const low = b.usd != null && b.usd < LOW_BALANCE_USD;
      const amount = b.usd != null ? `$${b.usd.toFixed(2)}` : "✓";
      const tip = b.usd != null ? `יתרה ב-${label}: ${amount}${low ? " — עומדת להיגמר" : ""}. לחצי להטענה.` : `${b.note || "היתרה לא זמינה"}. לחצי לפתיחת החיוב.`;
      return `<a class="badge ${low ? "warn" : "ok"} bal" href="${b.topUpUrl}" target="_blank" rel="noopener" title="${esc(tip)}">${label} <b>${amount}</b> <span class="plus">＋</span></a>`;
    });
  $("#keys").innerHTML = chips.join("");
}
async function loadBalances(fresh = false) {
  try { renderBalances((await api(`/api/balances${fresh ? "?fresh=1" : ""}`)).balances); } catch {}
}
// Coming back from a provider's billing tab: show the new balance right away.
document.addEventListener("visibilitychange", () => { if (!document.hidden && state.keys) loadBalances(true); });

// ---------------- create form ----------------

// Last-used settings per model (this browser), so switching tools and back keeps e.g. 16:9 / 1080p.
// Seed and draft are deliberately not remembered: a stale seed or a forgotten draft switch would surprise.
const NOT_REMEMBERED = new Set(["seed", "draft"]);
function rememberedSettings(modelId) {
  try { return JSON.parse(localStorage.getItem("studio.settings") || "{}")[modelId] || {}; } catch { return {}; }
}
function rememberSettings() {
  if (!state.model) return;
  try {
    const all = JSON.parse(localStorage.getItem("studio.settings") || "{}");
    all[state.model.id] = Object.fromEntries(Object.entries(state.values).filter(([k]) => !NOT_REMEMBERED.has(k)));
    localStorage.setItem("studio.settings", JSON.stringify(all));
  } catch {}
}

const KIND_TABS = [["video", "וידאו"], ["image", "תמונה"], ["voice", "קול"], ["tools", "כלים"]];
const tabOf = (m) => m.group === "Image" ? "image" : m.group === "Tools" ? "tools" : m.group === "Voice & lip sync" ? "voice" : "video";
function renderKindTabs() {
  const tab = state.kindTab || "video";
  $("#kindTabs").innerHTML = KIND_TABS.filter(([k]) => state.models.some((m) => tabOf(m) === k))
    .map(([k, t]) => `<button type="button" role="tab" aria-selected="${k === tab}" class="${k === tab ? "on" : ""}" data-k="${k}">${t}</button>`).join("");
  $("#kindTabs").querySelectorAll("button").forEach((b) => (b.onclick = () => {
    state.kindTab = b.dataset.k;
    renderKindTabs();
    const first = state.models.find((m) => tabOf(m) === b.dataset.k);
    if (first) selectModel(first.id);
  }));
  const sel = $("#model");
  sel.innerHTML = "";
  for (const m of state.models.filter((m) => tabOf(m) === tab)) {
    let group = [...sel.children].find((g) => g.label === heGroup(m.group));
    if (!group) { group = document.createElement("optgroup"); group.label = heGroup(m.group); sel.append(group); }
    group.append(new Option(heLabel(m.label), m.id));
  }
  renderModelCards();
}

// Model picker as cards: name, route/description line and tags; the chosen card also shows the model's note.
function renderModelCards() {
  const tab = state.kindTab || "video";
  const box = $("#modelCards");
  let lastGroup = null;
  box.innerHTML = state.models.filter((m) => tabOf(m) === tab).map((m) => {
    const [name, ...rest] = heLabel(m.label).split(" · ");
    const on = state.model?.id === m.id;
    const head = m.group !== lastGroup && (lastGroup = m.group) ? `<div class="card-group">${esc(heGroup(m.group))}</div>` : "";
    return `${head}<button type="button" role="radio" aria-checked="${on}" class="model-card-item ${on ? "on" : ""}" data-id="${m.id}">
      <span class="mc-name">${esc(name)}</span>
      ${rest.length ? `<span class="mc-sub">${esc(rest.join(" · "))}</span>` : ""}
      ${on && m.note ? `<span class="mc-note" dir="auto">${esc(heNote(m.note))}</span>` : ""}
    </button>`;
  }).join("");
  box.querySelectorAll(".model-card-item").forEach((b) => (b.onclick = () => selectModel(b.dataset.id)));
}

function selectModel(id, keep) {
  state.model = state.models.find((m) => m.id === id) || state.models[0];
  if (state.kindTab !== tabOf(state.model)) { state.kindTab = tabOf(state.model); renderKindTabs(); }
  $("#model").value = state.model.id;
  renderModelCards();
  try { localStorage.setItem("studio.model", state.model.id); } catch {}
  $("#modelNote").textContent = heNote(state.model.note || "");
  const kindHe = { video: "וידאו", image: "תמונה", audio: "קול" }[state.model.kind];
  const tags = [[kindHe, "kind"]];
  if (/people OK/.test(state.model.label)) tags.push(["מותר אנשים ברפרנסים", "ok"]);
  if (/no people/.test(state.model.label)) tags.push(["בלי אנשים ברפרנסים", "warn"]);
  if (/cheap/i.test(state.model.label)) tags.push(["זול", "ok"]);
  if (/\(new\)/.test(state.model.label)) tags.push(["חדש", "kind"]);
  $("#modelTags").innerHTML = tags.filter(([t]) => t).map(([t, c]) => `<span class="tag-chip ${c}">${esc(t)}</span>`).join("");
  // Voice models speak the text as typed and lip sync ignores it, so the English prompt assistant is hidden for both.
  const speaks = state.model.kind === "audio";
  $("#assistBtn").hidden = speaks || !!state.model.noPrompt;
  $("#prompt").placeholder = speaks ? "הקלידי את המילים המדויקות להקראה — בכל שפה"
    : state.model.noPrompt ? "לא בשימוש במודל הזה — הוסיפי את הקבצים למטה"
    : "תארי את השוט (עברית בסדר)… הקלידי @ כדי לבחור רפרנס";
  const r = state.model.refs;
  $("#refLimits").textContent = ["image", "video", "audio"].filter((k) => r[k]).map((k) => `${heRefKind(k)} ≤${r[k]}`).join(" · ") || "אין";
  keep ??= rememberedSettings(state.model.id); // explicit settings (Reuse) win over remembered ones
  state.values = {};
  for (const p of state.model.params) {
    let v = keep[p.key] !== undefined ? keep[p.key] : p.default;
    v = p.aliases?.[v] ?? v; // older jobs may use renamed option values
    if (p.type === "select" && !p.options.includes(v)) v = p.default; // option no longer offered
    state.values[p.key] = v;
  }
  renderParams();
  renderRefs();
  refreshEstimate();
}

function renderParams() {
  const box = $("#params");
  box.innerHTML = "";
  for (const p of state.model.params) {
    const wrap = document.createElement("label");
    wrap.className = "field";
    wrap.innerHTML = `<span>${esc(heParam(p.label))}</span>`;
    let input;
    if (p.type === "select") {
      input = document.createElement("select");
      for (const o of p.options) input.add(new Option(heOption(o), o));
      input.value = state.values[p.key];
      input.onchange = () => { state.values[p.key] = input.value; renderRefs(); refreshEstimate(); };
    } else if (p.type === "boolean") {
      input = document.createElement("select");
      input.add(new Option("פועל", "true"));
      input.add(new Option("כבוי", "false"));
      input.value = String(state.values[p.key]);
      input.onchange = () => {
        state.values[p.key] = input.value === "true";
        // Drafts are always 480p.
        if (p.key === "draft" && state.values.draft && "resolution" in state.values) {
          state.values.resolution = "480p";
          return renderParams(), refreshEstimate();
        }
        refreshEstimate();
      };
    } else {
      input = document.createElement("input");
      input.type = "number";
      if (p.min != null) input.min = p.min;
      if (p.max != null) input.max = p.max;
      input.placeholder = p.default == null ? "random" : "";
      input.value = state.values[p.key] ?? "";
      input.oninput = () => { state.values[p.key] = input.value === "" ? null : Number(input.value); refreshEstimate(); };
    }
    wrap.append(input);
    box.append(wrap);
    if (p.help) box.insertAdjacentHTML("beforeend", `<div class="help" dir="auto">${esc(heParam(p.label))}: ${esc(heHelp(p.help))}</div>`);
  }
}

// ModelArk and fal refuse Seedance references that show realistic people; say so before a failed attempt,
// with a one-click switch to the EvoLink route of the same Seedance version.
const PEOPLE_ROUTE = { "seedance-2.5": "seedance-2.5-evolink", "seedance-2.0": "seedance-2.0-evolink", "seedance-2.5-fal": "seedance-2.5-evolink" };
function renderPeopleNote() {
  const box = $("#peopleNote");
  const target = PEOPLE_ROUTE[state.model?.id];
  const hasVisual = state.refs.some((a) => a.kind === "image" || a.kind === "video");
  box.hidden = !(target && hasVisual && state.models.some((m) => m.id === target));
  if (box.hidden) return;
  box.innerHTML = `<span>יש רפרנס עם אדם? המסלול הזה חוסם פנים ריאליסטיות.</span> <button class="ghost" id="peopleSwitch">החליפי ל-EvoLink</button>`;
  $("#peopleSwitch").onclick = () => selectModel(target, { ...state.values, draft: false });
}

// Frame mode: images are a start frame (+ optional end frame) rather than @Image references.
// Kling always works this way; Seedance / MiniMax do when "Images as" is first_frame or first_last.
function frameMode() {
  const role = state.values.image_role;
  if (state.model?.frames === "always" || role === "first_last") return 2;
  return role === "first_frame" ? 1 : 0;
}

function refLabels() {
  const n = { image: 0, video: 0, audio: 0 };
  const frames = frameMode();
  return state.refs.map((a) => {
    const i = ++n[a.kind];
    if (a.kind === "image" && frames && i <= frames) return i === 1 ? "פריים התחלה" : "פריים סיום";
    return `@${a.kind[0].toUpperCase()}${a.kind.slice(1)} ${i}`;
  });
}

function renderRefs() {
  const labels = refLabels();
  $("#refs").innerHTML = state.refs.map((a, i) => {
    const thumb = a.uploading ? `<div class="thumb">…</div>`
      : a.kind === "image" ? `<img class="thumb" src="${a.url}">`
      : a.kind === "video" ? videoThumb(a.url, 'class="thumb"')
      : `<div class="thumb">♪</div>`;
    const info = a.duration ? ` · ${a.duration.toFixed(1)}s` : "";
    return `<div class="ref ${a.uploading ? "uploading" : ""}">${thumb}<span class="tag ${labels[i].endsWith("frame") ? "frame" : ""}">${labels[i]}</span>
      <button class="x" data-i="${i}" title="הסרה">×</button><div class="name" title="${esc(a.name)}">${esc(a.name)}${info}</div></div>`;
  }).join("");
  $("#refs").querySelectorAll(".x").forEach((b) => (b.onclick = () => { state.refs.splice(Number(b.dataset.i), 1); renderRefs(); refreshEstimate(); }));
  // Two frames: one click swaps which image opens the shot and which one ends it.
  const images = state.refs.filter((a) => a.kind === "image" && !a.uploading);
  if (frameMode() === 2 && images.length === 2) {
    const swap = document.createElement("button");
    swap.className = "ghost swap";
    swap.textContent = "⇄ החלפה בין התחלה לסיום";
    swap.onclick = () => {
      const [i, j] = images.map((a) => state.refs.indexOf(a));
      [state.refs[i], state.refs[j]] = [state.refs[j], state.refs[i]];
      renderRefs();
      refreshEstimate();
    };
    $("#refs").append(swap);
  }
  renderPeopleNote();
  const hint = frameMode() === 2 ? "גררי פריים התחלה, ואחריו פריים סיום (לא חובה)" : frameMode() === 1 ? "גררי את פריים ההתחלה" : "גררי לכאן תמונות / וידאו / אודיו";
  $("#dropText").textContent = hint;
}

// Camera originals (30-40 MB, 8K) are rejected by the providers' moderation ("use smaller media inputs") and add
// nothing to the result, so big photos are shrunk in the browser before upload. Small files go up untouched.
const REF_MAX_SIDE = 3072;
const REF_MAX_BYTES = 6 * 1024 * 1024;
async function shrinkImage(f) {
  if (!/^image\/(jpeg|png|webp)$/.test(f.type)) return f;
  let bmp;
  try {
    bmp = await createImageBitmap(f, { imageOrientation: "from-image" });
    const scale = Math.min(1, REF_MAX_SIDE / Math.max(bmp.width, bmp.height));
    // WebP is re-saved as JPEG even when small: some video providers cannot read it as a reference.
    if (scale === 1 && f.size <= REF_MAX_BYTES && f.type !== "image/webp") return f;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; // JPEG has no transparency
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.9));
    if (!blob || (blob.size >= f.size && f.type !== "image/webp")) return f;
    return new File([blob], f.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return f; // Not decodable here — upload as is and let the server decide.
  } finally {
    bmp?.close?.();
  }
}

async function addFiles(files) {
  for (const original of files) {
    const f = await shrinkImage(original);
    const placeholder = { uploading: true, name: f.name, kind: (f.type.split("/")[0] || "image") };
    state.refs.push(placeholder);
    renderRefs();
    try {
      const asset = await api("/api/assets", { method: "POST", body: f, headers: { "Content-Type": f.type || "application/octet-stream", "X-Filename": encodeURIComponent(f.name) } });
      state.refs[state.refs.indexOf(placeholder)] = asset;
    } catch (e) {
      state.refs.splice(state.refs.indexOf(placeholder), 1);
      showError(e.message);
    }
    renderRefs();
  }
  refreshEstimate();
}

const drop = $("#drop");
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); addFiles([...e.dataTransfer.files]); };
$("#fileInput").onchange = (e) => { addFiles([...e.target.files]); e.target.value = ""; };
document.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) addFiles(files);
});

function request() {
  const text = $("#prompt").value;
  return {
    model: state.model.id,
    params: state.values,
    refs: state.refs.filter((a) => !a.uploading).map((a) => a.id),
    prompts: $("#shotList").checked ? text.split("\n") : [text],
    brief: assistBrief || undefined,
    count: Number($("#count").value) || 1,
    vary_seed: $("#varySeed").checked,
  };
}

let estTimer;
function refreshEstimate() {
  rememberSettings();
  clearTimeout(estTimer);
  estTimer = setTimeout(async () => {
    showError("");
    try {
      const est = await api("/api/estimate", { method: "POST", body: request() });
      state.estimate = est;
      renderBudget(est.budget);
      const b = est.budget;
      const over = b.cap != null && b.spent + est.total > b.cap;
      $("#cost").innerHTML = `
        <div class="total">${est.perJob.approx ? "~" : ""}${usd(est.total)}</div>
        <div>${est.jobs} ${est.jobs > 1 ? "משימות" : "משימה"} × ${usd(est.perJob.usd)}</div>
        ${est.perJob.lines.map((l) => `<div>${esc(l)}</div>`).join("")}
        ${est.perJob.warnings.map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join("")}
        ${b.cap == null ? `<div class="over">קודם יש לקבוע תקרה חודשית (סרגל עליון ← תקרה)</div>` : ""}
        ${over ? `<div class="over">חורג מהתקרה החודשית (נשארו ${usd(b.remaining)})</div>` : ""}`;
      $("#go").disabled = b.cap == null || over || state.refs.some((a) => a.uploading);
      $("#go").textContent = `יצירה ${est.jobs > 1 ? `${est.jobs} · ` : "· "}${est.perJob.approx ? "~" : ""}${usd(est.total)}`;
    } catch (e) {
      state.estimate = null;
      $("#cost").innerHTML = `<div class="over">${esc(e.message)}</div>`;
      $("#go").disabled = true;
      $("#go").textContent = "יצירה";
    }
  }, 200);
}

["#prompt", "#count"].forEach((s) => $(s).addEventListener("input", refreshEstimate));
["#shotList", "#varySeed"].forEach((s) => $(s).addEventListener("change", refreshEstimate));
$("#model").onchange = () => selectModel($("#model").value);

$("#go").onclick = async () => {
  const est = state.estimate;
  if (!est) return;
  if (est.total >= CONFIRM_ABOVE_USD && !confirm(`הפעולה תעלה בערך ${usd(est.total)}. להמשיך?`)) return;
  $("#go").disabled = true;
  try {
    const out = await api("/api/jobs", { method: "POST", body: { ...request(), confirmedTotal: est.total } });
    renderBudget(out.budget);
    switchTab("queue");
    await loadJobs();
  } catch (e) {
    showError(e.message);
  }
  refreshEstimate();
};

function showError(msg) {
  $("#error").hidden = !msg;
  $("#error").textContent = msg;
}

// ---------------- results ----------------

// ---------------- navigation: every screen has its own address (#...) so Back and Refresh work ----------------
// #queue #library #archive #spend | #file-<id> | #join, #join-add-<id>, #join-edit-<id> | #split, #split-<id> | #keys
const ROUTED = ["detail", "composer", "split", "keysDlg", "projectsDlg"].map((id) => $(`#${id}`));
const dlgHash = (dlg) => dlg.id === "detail" ? `#file-${dlg.dataset.job}` : dlg.id === "composer" ? (dlg.dataset.route || "#join") : dlg.id === "split" ? (dlg.dataset.route || "#split") : dlg.id === "projectsDlg" ? "#projects" : "#keys";
// A new history entry for a screen that was opened from inside the app (state.app marks entries made here).
function pushHash(hash) { if (location.hash !== hash) history.pushState({ app: true }, "", hash); }
function pushRoute(dlg) { pushHash(dlgHash(dlg)); }
// Closing a screen goes back to where we were; a screen reached by a direct link falls back to the current tab.
function leaveRoute(dlg) {
  if (dlg.dataset.quiet) { delete dlg.dataset.quiet; return; }
  if (location.hash !== dlgHash(dlg)) return;
  if (history.state?.app) history.back();
  else history.replaceState(null, "", `#${state.tab}`);
}
const quietClose = (dlg) => { dlg.dataset.quiet = "1"; dlg.close(); };
function switchTab(tab) {
  pushHash(`#${tab}`);
  applyTab(tab);
}
function applyTab(tab) {
  state.tab = tab;
  document.querySelectorAll(".tabs > button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  for (const t of ["queue", "library", "archive", "spend"]) $(`#${t}`).hidden = t !== tab;
  if (tab === "spend") loadSpend();
  else { loadJobs.sig = null; renderJobs(); loadJobs(); }
}
document.querySelectorAll(".tabs > button").forEach((b) => (b.onclick = () => (b.dataset.tab === "compose" ? openProjects().catch((e) => alert(e.message)) : switchTab(b.dataset.tab))));

// Applies the address in the bar: shows that tab / screen and closes screens that do not belong to it.
let routeTimer = null;
function scheduleRoute() { clearTimeout(routeTimer); routeTimer = setTimeout(route, 0); }
async function route() {
  const h = location.hash || "#queue";
  for (const dlg of ROUTED) if (dlg.open && dlgHash(dlg) !== h) quietClose(dlg);
  let m;
  if (/^#(queue|library|archive|spend)$/.test(h)) return applyTab(h.slice(1));
  if (!state.models.length) return; // still booting; boot() calls route() again
  if ((splitReturn || composerReturning) && /^#(join|project-)/.test(h)) return; // the split screen is handing back to the composer
  try {
    if ((m = h.match(/^#file-(.+)$/))) { if (!$("#detail").open) await openDetail(m[1]); }
    else if (h === "#projects") { if (!$("#projectsDlg").open) await openProjects(); }
    else if ((m = h.match(/^#project-(.+)$/))) { if (!$("#composer").open) await openComposer({ project: await api(`/api/projects/${m[1]}`) }); }
    else if (h === "#join") { if (!$("#composer").open) await openComposer(); }
    else if ((m = h.match(/^#join-add-(.+)$/))) { if (!$("#composer").open) await openComposer({ preselect: m[1] }); }
    else if ((m = h.match(/^#join-edit-(.+)$/))) { if (!$("#composer").open) await openComposer({ edit: await api(`/api/jobs/${m[1]}`) }); }
    else if (h === "#split" || (m = h.match(/^#split-(.+)$/))) { if (!$("#split").open) await openSplit(m?.[1]); }
    else if (h === "#keys") { if (!$("#keysDlg").open) openKeys(); }
    else applyTab(state.tab);
  } catch { history.replaceState(null, "", `#${state.tab}`); }
}
addEventListener("popstate", scheduleRoute);
addEventListener("hashchange", scheduleRoute);
$("#filterLabel").onchange = $("#filterModel").onchange = $("#filterKind").onchange = $("#filterOrigin").onchange = () => loadJobs();
$("#search").oninput = () => { clearTimeout(loadJobs.t); loadJobs.t = setTimeout(loadJobs, 250); };

// Video thumbnails are still images, not <video> elements: Chrome allows only ~75 live players per page, and a
// long queue plus the library used them all up, so the video in the detail view stayed blank. One frame of each
// video is grabbed once (one player at a time), cached, and shown as an <img>.
const BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const posters = new Map(); // video url → data URL (or null when the frame could not be read)
let posterChain = Promise.resolve();
function videoThumb(url, attrs = "") {
  return `<img data-video="${url}" ${attrs} src="${posters.get(url) || BLANK}" style="background:#000">`;
}
function grabFrame(url) {
  return new Promise((done) => {
    const v = document.createElement("video");
    let finished = false;
    const finish = (data) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      v.removeAttribute("src");
      v.load(); // releases the player
      done(data);
    };
    const timer = setTimeout(() => finish(null), 20_000);
    v.muted = true;
    v.preload = "auto";
    v.onloadedmetadata = () => (v.currentTime = Math.min(0.5, (v.duration || 1) / 2));
    v.onseeked = () => {
      try {
        const scale = Math.min(1, 480 / Math.max(v.videoWidth, v.videoHeight));
        const c = document.createElement("canvas");
        c.width = Math.round(v.videoWidth * scale);
        c.height = Math.round(v.videoHeight * scale);
        c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
        finish(c.toDataURL("image/jpeg", 0.8));
      } catch { finish(null); }
    };
    v.onerror = () => finish(null);
    v.src = url;
  });
}
function fillPosters(root = document) {
  for (const img of root.querySelectorAll("img[data-video]")) {
    const url = img.dataset.video;
    if (posters.get(url)) { if (img.src !== posters.get(url)) img.src = posters.get(url); continue; }
    if (posters.has(url)) continue; // being grabbed, or failed
    posters.set(url, null);
    posterChain = posterChain.then(() => grabFrame(url)).then((data) => {
      if (!data) return;
      posters.set(url, data);
      for (const el of document.querySelectorAll("img[data-video]")) if (el.dataset.video === url) el.src = data;
    });
  }
}
new MutationObserver(() => fillPosters()).observe(document.body, { childList: true, subtree: true });
// Library tiles play on hover: the still is swapped for a real player only while the pointer is on it.
document.addEventListener("mouseover", (e) => {
  const img = e.target.closest?.("img[data-video][data-hover]");
  if (!img || img.style.display === "none") return;
  const v = document.createElement("video");
  Object.assign(v, { src: img.dataset.video, muted: true, loop: true, playsInline: true, autoplay: true });
  img.style.display = "none";
  img.after(v);
  v.onmouseleave = () => { v.removeAttribute("src"); v.load(); v.remove(); img.style.display = ""; };
});

function mediaTag(o, attrs = "") {
  if (!o) return "";
  // #t=0.5 makes the browser show a real frame instead of the (often black) first frame.
  return o.kind === "video" ? videoThumb(o.url, attrs)
    : o.kind === "audio" ? `<div class="audio-thumb" title="אודיו">♪</div>`
    : `<img src="${o.url}" loading="lazy">`;
}

const ACTIVE = ["queued", "submitting", "running", "downloading"];

// Transitions offered in the composer (the server accepts the same names: server/transitions.ts).
const TRANSITIONS = [
  ["עמעום", [["fade", "עמעום"], ["fadeblack", "דרך שחור"], ["fadewhite", "דרך לבן"], ["dissolve", "התמוססות"]]],
  ["החלקה", [["slideright", "החלקה ימינה"], ["slideleft", "החלקה שמאלה"], ["slideup", "החלקה למעלה"], ["slidedown", "החלקה למטה"]]],
  ["ניגוב", [["wiperight", "ניגוב ימינה"], ["wipeleft", "ניגוב שמאלה"], ["diagtl", "ניגוב אלכסוני"]]],
  ["צורות", [["circleopen", "עיגול נפתח"], ["circleclose", "עיגול נסגר"], ["vertopen", "פתיחה לרוחב"], ["horzopen", "פתיחה לגובה"], ["radial", "מחוג שעון"]]],
  ["אפקטים", [["zoomin", "זום פנימה"], ["hblur", "טשטוש"], ["pixelize", "פיקסלים"], ["hlwind", "רוח"]]],
];
const TRANSITION_NAMES = Object.fromEntries(TRANSITIONS.flatMap(([, list]) => list));

// A downloaded file gets the name given with "rename". The name is read at click time, so a rename made after the
// link was drawn still counts. Without a given name the file keeps its own name.
function downloadName(job, index) {
  const file = decodeURIComponent(job.outputs[index].url.split("?")[0].split("/").pop());
  const title = (job.title || "").replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-").replace(/^[\s.]+|[\s.]+$/g, "");
  if (!title) return file;
  const ext = file.includes(".") ? file.slice(file.lastIndexOf(".")) : "";
  const num = job.outputs.length > 1 ? ` (${index + 1})` : "";
  const base = title.toLowerCase().endsWith(ext.toLowerCase()) ? title.slice(0, title.length - ext.length) : title;
  return `${base}${num}${ext}`;
}

document.addEventListener("click", async (e) => {
  const link = e.target.closest?.("a[data-dl]");
  if (!link) return;
  e.preventDefault();
  const [id, index] = link.dataset.dl.split(":");
  const a = document.createElement("a");
  a.href = link.getAttribute("href");
  a.download = "";
  try { a.download = downloadName(await api(`/api/jobs/${id}`), Number(index)); } catch {} // no name: download under the file's own name
  a.click();
});
// Labels: small tags with an ✕ that removes the label from that file only.
const labelChips = (j) => (j.labels || []).length ? `<div class="lbl-tags">${j.labels.map((l) => `<span class="lbl-chip">${esc(l)}<button type="button" class="lbl-x" data-job="${j.id}" data-label="${esc(l)}" aria-label="הסרת התווית" title="הסרת התווית מהקובץ">×</button></span>`).join("")}</div>` : "";
state.picked = new Set();
// Seedance through ModelArk / fal refuses references with realistic people; EvoLink's route accepts them.
const faceBlocked = (j) => j.status === "failed" && j.model.startsWith("seedance") && !j.model.endsWith("-evolink") && /real person|realistic faces|likeness/i.test(j.error || "");

function renderJobs() {
  const active = state.jobs.filter((j) => ACTIVE.includes(j.status)).length;
  $("#activeCount").textContent = active || "";
  if (state.tab === "queue" || state.tab === "archive") {
    const box = $(state.tab === "archive" ? "#archive" : "#queue");
    const inArchive = state.tab === "archive";
    box.innerHTML = state.jobs.length ? state.jobs.map((j) => `
      <div class="job" data-id="${j.id}">
        <div class="media">${j.outputs[0] ? mediaTag(j.outputs[0]) : esc(heStatus(j.status))}</div>
        <div style="min-width:0">
          <div class="prompt">${j.title ? `<b>${esc(j.title)}</b> · ` : ""}${esc(j.prompt || "(בלי פרומפט)")}</div>
          ${labelChips(j)}
          <div class="meta"><span class="status ${j.status}">${heStatus(j.status)}</span>${j.params.draft ? ` · <b>טיוטה</b>` : ""} · ${esc(j.model)} · ${j.cost_actual != null ? usd(j.cost_actual) : `~${usd(j.cost_estimate)}`} · ${new Date(j.created_at).toLocaleString()}</div>
          ${j.error ? `<div class="err">${esc(j.error)}</div>` : ""}
        </div>
        <div class="row-actions">
          <button class="ghost copybtn" data-job="${j.id}" title="העתקת הפרומפט ללוח">העתקת פרומפט</button>
          <button class="ghost reuse" data-id="${j.id}" title="טעינה מחדש של הפרומפט, ההגדרות והרפרנסים לטופס">שימוש חוזר</button>
          ${faceBlocked(j) ? `<button class="ghost evolink" data-id="${j.id}" title="טעינת הבקשה עם Seedance 2.5 דרך EvoLink, שמקבל אנשים ברפרנסים">ניסיון ב-EvoLink</button>` : ""}
          ${j.outputs.map((o, i) => `<a class="ghost dl" href="${o.url}" download data-dl="${j.id}:${i}" title="שמירת עותק במכשיר הזה">הורדה${j.outputs.length > 1 ? ` ${i + 1}` : ""}</a>`).join("")}
          ${j.status === "queued" ? `<button class="ghost cancel" data-id="${j.id}">ביטול</button>` : ""}
          ${ACTIVE.includes(j.status) ? "" : `${j.model === "join" && j.params.sources && j.status === "done" ? `<button class="ghost editjoin" data-id="${j.id}" title="עריכת הסדר והקיצוץ של הקליפים בקובץ המחובר">עריכת חיבור</button>` : ""}<button class="ghost star ${j.starred ? "on" : ""}" data-id="${j.id}" data-on="${j.starred ? 1 : 0}" title="${j.starred ? "הסרת הכוכב" : "סימון בכוכב — מוסיף לחיבור"}" aria-label="כוכב">${j.starred ? "★" : "☆"}</button><button class="ghost ren" data-id="${j.id}" title="שינוי שם">שינוי שם</button><button class="ghost det" data-id="${j.id}" title="מעתיק ללוח את שם הקובץ והנתיב המלא שלו בשרת">העתק שם וניתוב</button><button class="ghost arch" data-id="${j.id}" data-restore="${inArchive ? 1 : 0}" title="${inArchive ? "החזרה מהארכיון" : "העברה לארכיון — אפשר לשחזר אחר כך"}">${inArchive ? "שחזור" : "ארכיון"}</button><button class="ghost del" data-id="${j.id}" title="מחיקה סופית של הקובץ">מחיקה</button>`}
        </div>
      </div>`).join("") : `<div class="empty">${inArchive ? "הארכיון ריק." : "עדיין אין משימות."}</div>`;
    box.querySelectorAll(".job").forEach((el) => (el.onclick = (e) => {
      if (e.target.closest(".row-actions")) return;
      openDetail(el.dataset.id);
    }));
    box.querySelectorAll(".evolink").forEach((b) => (b.onclick = async () => {
      try {
        const j = await api(`/api/jobs/${b.dataset.id}`);
        // Keep the same Seedance generation the request was made for (2.0 stays 2.0, which is also cheaper).
        const target = j.model === "seedance-2.0" ? "seedance-2.0-evolink" : "seedance-2.5-evolink";
        await detailAction("rerun", { ...j, model: target, params: { ...j.params, draft: false } });
      } catch (e) { alert(e.message); }
    }));
    box.querySelectorAll(".reuse").forEach((b) => (b.onclick = async () => {
      try { await detailAction("rerun", await api(`/api/jobs/${b.dataset.id}`)); } catch (e) { alert(e.message); }
    }));
    box.querySelectorAll(".det").forEach((b) => (b.onclick = () => copyPath(b.dataset.id)));
    box.querySelectorAll(".editjoin").forEach((b) => (b.onclick = async () => { try { openComposer({ edit: await api(`/api/jobs/${b.dataset.id}`) }); } catch (e) { alert(e.message); } }));
    box.querySelectorAll(".star").forEach((b) => (b.onclick = () => starJob(b.dataset.id, b.dataset.on !== "1")));
    box.querySelectorAll(".ren").forEach((b) => (b.onclick = () => renameJob(b.dataset.id)));
    box.querySelectorAll(".arch").forEach((b) => (b.onclick = () => archiveJob(b.dataset.id, b.dataset.restore !== "1")));
    box.querySelectorAll(".del").forEach((b) => (b.onclick = () => deleteJob(b.dataset.id)));
    box.querySelectorAll(".cancel").forEach((b) => (b.onclick = async () => {
      try { await api(`/api/jobs/${b.dataset.id}/cancel`, { method: "POST" }); loadJobs(); } catch (e) { alert(e.message); }
    }));
  } else if (state.tab === "library") {
    const tiles = state.jobs.filter((j) => j.status === "done").flatMap((j) => j.outputs.map((o, i) => ({ j, o, i })));
    $("#library").innerHTML = tiles.length ? tiles.map(({ j, o }) => `
      <div class="tile ${state.picked.has(j.id) ? "picked" : ""}" data-id="${j.id}">${mediaTag(o, "data-hover")}
        <input type="checkbox" class="tile-pick" data-id="${j.id}" ${state.picked.has(j.id) ? "checked" : ""} aria-label="בחירה" title="בחירה — כדי לתת תווית לכמה קבצים יחד">
        <button class="tile-star ${j.starred ? "on" : ""}" data-id="${j.id}" data-on="${j.starred ? 1 : 0}" title="${j.starred ? "הסרת הכוכב" : "סימון בכוכב — מוסיף לחיבור"}" aria-label="כוכב">${j.starred ? "★" : "☆"}</button>
        <div class="tile-actions"><button class="det" data-id="${j.id}" title="העתקת שם הקובץ והנתיב שלו">העתק שם וניתוב</button><button class="ren" data-id="${j.id}" title="שינוי שם">שינוי שם</button><button class="arch" data-id="${j.id}" title="העברה לארכיון">ארכיון</button><button class="del" data-id="${j.id}" title="מחיקה סופית">מחיקה</button></div>
        <div class="cap">${esc(j.model)} · ${esc(j.title || j.prompt.slice(0, 60))}${labelChips(j)}</div></div>`).join("") : `<div class="empty">עדיין לא נוצר כלום.</div>`;
    $("#library").querySelectorAll(".tile").forEach((el) => (el.onclick = () => openDetail(el.dataset.id)));
    $("#library").querySelectorAll(".tile .tile-star").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); starJob(b.dataset.id, b.dataset.on !== "1"); }));
    $("#library").querySelectorAll(".tile .det").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); copyPath(b.dataset.id); }));
    $("#library").querySelectorAll(".tile .ren").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); renameJob(b.dataset.id); }));
    $("#library").querySelectorAll(".tile .arch").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); archiveJob(b.dataset.id, true); }));
    $("#library").querySelectorAll(".tile .tile-pick").forEach((c) => {
      c.onclick = (e) => e.stopPropagation();
      c.onchange = () => { c.checked ? state.picked.add(c.dataset.id) : state.picked.delete(c.dataset.id); c.closest(".tile").classList.toggle("picked", c.checked); renderBulk(); };
    });
    $("#library").querySelectorAll(".tile .del").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); deleteJob(b.dataset.id); }));
  }
  renderBulk();
}

// Multi-select bar (library only): add a label to every picked file, or remove one.
function renderBulk() {
  const bar = $("#bulkBar");
  bar.hidden = state.tab !== "library" || state.picked.size === 0;
  if (bar.hidden) return;
  $("#bulkCount").textContent = `נבחרו ${state.picked.size}`;
  const present = [...new Set(state.jobs.filter((j) => state.picked.has(j.id)).flatMap((j) => j.labels || []))];
  $("#bulkRemoveSel").innerHTML = `<option value="">הסרת תווית…</option>` + present.map((l) => `<option>${esc(l)}</option>`).join("");
}
const NO_LABEL = "\u0001none"; // control chars are stripped from real labels, so no label can collide
async function loadLabels() {
  try {
    const { labels } = await api("/api/labels");
    state.labelList = labels;
    $("#labelList").innerHTML = labels.map((l) => `<option value="${esc(l.label)}"></option>`).join("");
    const cur = $("#filterLabel").value;
    $("#filterLabel").innerHTML = `<option value="">כל התוויות</option><option value="${NO_LABEL}">ללא תווית בכלל</option>` + labels.map((l) => `<option value="${esc(l.label)}">${esc(l.label)} (${l.count})</option>`).join("");
    $("#filterLabel").value = cur === NO_LABEL || labels.some((l) => l.label === cur) ? cur : "";
  } catch { /* the list is a convenience; the rest keeps working */ }
}
async function labelsChanged() { await loadLabels(); loadJobs.sig = null; await loadJobs(); renderBulk(); } // labels first: the filter may reset
$("#bulkAdd").onclick = async () => {
  const add = $("#bulkLabel").value.split(",").map((x) => x.trim()).filter(Boolean);
  if (!add.length || !state.picked.size) return;
  try { await api("/api/jobs/labels", { method: "POST", body: { ids: [...state.picked], add } }); $("#bulkLabel").value = ""; await labelsChanged(); } catch (e) { alert(e.message); }
};
$("#bulkRemove").onclick = async () => {
  const label = $("#bulkRemoveSel").value;
  if (!label) return;
  try { await api("/api/jobs/labels/remove", { method: "POST", body: { ids: [...state.picked], label } }); await labelsChanged(); } catch (e) { alert(e.message); }
};
$("#bulkAll").onclick = () => { for (const j of state.jobs) if (j.status === "done") state.picked.add(j.id); renderJobs(); renderBulk(); };
$("#bulkClear").onclick = () => { state.picked.clear(); renderJobs(); renderBulk(); };
document.addEventListener("click", async (e) => {
  const x = e.target.closest?.(".lbl-x");
  if (!x) return;
  e.stopPropagation();
  try { await api("/api/jobs/labels/remove", { method: "POST", body: { ids: [x.dataset.job], label: x.dataset.label } }); await labelsChanged(); } catch (err) { alert(err.message); }
}, true);

async function loadJobs() {
  const qs = new URLSearchParams({ limit: "200" });
  if ($("#filterLabel").value === NO_LABEL) qs.set("nolabel", "1");
  else if ($("#filterLabel").value) qs.set("label", $("#filterLabel").value);
  if ($("#filterModel").value) qs.set("model", $("#filterModel").value);
  if ($("#search").value) qs.set("q", $("#search").value);
  if (state.tab === "archive") qs.set("archived", "1");
  try {
    const data = await api(`/api/jobs?${qs}`);
    const kind = $("#filterKind").value, origin = $("#filterOrigin").value;
    if (kind || origin) {
      data.jobs = data.jobs.filter((j) =>
        (!kind || j.outputs.some((o) => o.kind === kind)) &&
        (!origin || (origin === "split" ? j.model === "split" : j.model !== "split")));
    }
    const sig = JSON.stringify(data.jobs.map((j) => [j.id, j.status, j.error, j.outputs.length, j.labels, j.title]));
    renderBudget(data.budget);
    if (sig !== loadJobs.sig) {
      if (loadJobs.sig) { refreshEstimate(); loadBalances(true); }
      loadJobs.sig = sig;
      state.jobs = data.jobs;
      if (state.tab === "library") for (const id of [...state.picked]) if (!data.jobs.some((j) => j.id === id)) state.picked.delete(id); // only against fresh data
      renderJobs();
    }
  } catch (e) {
    console.error(e);
  }
}

async function loadSpend() {
  const s = await api("/api/spend");
  renderBudget(s);
  const rows = (list, key) => list.map((r) => `<tr><td>${esc(r[key])}</td><td class="num">${r.jobs}</td><td class="num">${usd(r.total || 0)}</td></tr>`).join("");
  $("#spend").innerHTML = `
    <h3>החודש לפי מודל</h3>
    <table class="spend"><tr><th>מודל</th><th class="num">משימות</th><th class="num">הוצאה</th></tr>${rows(s.byModel, "model") || `<tr><td colspan=3 class="empty">—</td></tr>`}</table>
    <h3>לפי חודש</h3>
    <table class="spend"><tr><th>חודש</th><th class="num">משימות</th><th class="num">הוצאה</th></tr>${rows(s.byMonth, "month") || `<tr><td colspan=3 class="empty">—</td></tr>`}</table>
    <p class="note">הוצאה = העלות המדויקת מהספק כשהיא מדווחת (ModelArk), אחרת האומדן שלפני ההרצה. משימות שנכשלו לא נספרות.</p>`;
}

// ---------------- stars + compose tab ----------------

async function starJob(id, starred) {
  try {
    await api(`/api/jobs/${id}/star`, { method: "POST", body: { starred } });
    loadJobs.sig = null;
    await loadJobs();
    return true;
  } catch (e) { alert(e.message); return false; }
}

// ---------------- archive / delete ----------------

async function archiveJob(id, archived) {
  try {
    await api(`/api/jobs/${id}/archive`, { method: "POST", body: { archived } });
    loadJobs.sig = null;
    await loadJobs();
    return true;
  } catch (e) { alert(e.message); return false; }
}

// Every prompt field has a copy button (.copybtn). Capture phase, so a button inside a clickable row doesn't also open the row.
document.addEventListener("click", async (e) => {
  const b = e.target.closest?.(".copybtn");
  if (!b) return;
  e.stopPropagation();
  const text = b.dataset.from ? $(b.dataset.from).value
    : b.dataset.job ? state.jobs.find((j) => j.id === b.dataset.job)?.prompt
    : b.nextElementSibling?.textContent;
  if (!text) return;
  const old = b.textContent;
  try { await navigator.clipboard.writeText(text); b.textContent = "הועתק ✓"; }
  catch { prompt("העתיקי את הפרומפט (Ctrl+C):", text); return; }
  setTimeout(() => (b.textContent = old), 1500);
}, true);

// "Copy name and path": puts the file's full path (which ends with its file name) on the clipboard.
async function copyPath(id) {
  try {
    const { paths } = await api(`/api/jobs/${id}/path`);
    const text = paths.join("\n");
    try { await navigator.clipboard.writeText(text); }
    catch { prompt("העתיקי את הנתיב (Ctrl+C):", text); return; }
    alert(`הועתק ללוח:\n${text}`);
  } catch (e) { alert(e.message); }
}

async function renameJob(id) {
  const cur = state.jobs.find((j) => j.id === id)?.title ?? "";
  const title = prompt("שם חדש לקובץ (ריק = חזרה להצגת הפרומפט):", cur);
  if (title == null) return;
  try {
    await api(`/api/jobs/${id}/rename`, { method: "POST", body: { title } });
    // inside a file's window: update the name where it is, without leaving the file (or restarting the player)
    const det = $("#detail"), shown = det.open && det.dataset.job === id && det.querySelector("#detTitle");
    if (shown) { try { const fresh = await api(`/api/jobs/${id}`); shown.textContent = fresh.title ? ` · ${fresh.title}` : ""; } catch { shown.textContent = title.trim() ? ` · ${title.trim()}` : ""; } } // a failed refetch must not look like a failed rename
    loadJobs.sig = null;
    await loadJobs();
  } catch (e) { alert(e.message); }
}

async function deleteJob(id) {
  if (!confirm("למחוק את הקובץ הזה סופית? אי אפשר לשחזר. (אם רק רוצה להסתיר — עדיף ארכיון.)")) return false;
  try {
    await api(`/api/jobs/${id}/delete`, { method: "POST" });
    if ($("#detail").open) $("#detail").close();
    loadJobs.sig = null;
    await loadJobs();
    return true;
  } catch (e) { alert(e.message); return false; }
}

// Space bar pauses / resumes the player in the open split or detail window. It works even when a button or the
// file list has the focus (a freshly opened window focuses its close button), but never while typing text.
const openPlayer = () => [...document.querySelectorAll("dialog[open]")].pop()?.querySelector("video:not([data-nospace]), audio");
const SPACE_KEEPS_FOCUS = "button, select, a, input[type=checkbox], input[type=number]"; // space must not press / toggle / type here while a player is open
const isSpace = (e) => e.code === "Space" && !e.ctrlKey && !e.metaKey && !e.altKey;
document.addEventListener("keydown", (e) => {
  if (!isSpace(e)) return;
  const t = e.target;
  if (t.closest?.("input:not([type=checkbox]):not([type=number]), textarea, [contenteditable]") || /^(VIDEO|AUDIO)$/.test(t.tagName)) return; // video/audio handle space themselves
  const player = openPlayer();
  if (!player) return;
  e.preventDefault();
  if (t.closest?.("input[type=number]")) t.blur(); // a number box would otherwise keep the space for itself
  if (player.paused) player.play().catch(() => {}); else player.pause();
});
// A button activates on space-up: stop that too while a player is open, so space never presses the focused button.
document.addEventListener("keyup", (e) => {
  if (isSpace(e) && openPlayer() && e.target.closest?.(SPACE_KEEPS_FOCUS)) e.preventDefault();
});

// ---------------- import files from this computer ----------------

$("#importBtn").onclick = () => $("#importInput").click();
$("#importInput").onchange = async (e) => {
  const list = [...e.target.files];
  e.target.value = "";
  if (!list.length) return;
  const btn = $("#importBtn");
  const failed = [];
  btn.disabled = true;
  for (const [n, f] of list.entries()) {
    btn.textContent = `מייבא ${n + 1} מתוך ${list.length}…`;
    try {
      await api("/api/import", { method: "POST", body: f, headers: { "Content-Type": f.type || "application/octet-stream", "X-Filename": encodeURIComponent(f.name) } });
    } catch (err) { failed.push(`${f.name}: ${err.message}`); }
  }
  btn.disabled = false;
  btn.textContent = "ייבוא קבצים";
  if (failed.length) alert(`חלק מהקבצים לא יובאו:\n${failed.join("\n")}`);
  switchTab("library");
};

// ---------------- composer (full screen): arrange, trim, preview and join ----------------
// Two views of the same project - a timeline and a clean list. Both share one player, one selection,
// the same drag and drop, trimming, undo and "play all", so everything behaves the same in either one.

const COMPOSER_UNDO_MAX = 50;

let splitReturn = null; // set while a split was started from the composer: where to come back to, and what was split

// A short burst of confetti inside `host` (a modal dialog covers anything added to the page itself).
function confetti(host) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const layer = document.createElement("div");
  layer.className = "confetti";
  layer.setAttribute("aria-hidden", "true");
  host.append(layer);
  const colors = ["#7c5cff", "#ff5c8a", "#ffc53d", "#2ec4b6", "#4aa8ff"];
  for (let i = 0; i < 140; i++) {
    const bit = document.createElement("i");
    bit.style.left = `${Math.random() * 100}%`;
    bit.style.background = colors[i % colors.length];
    layer.append(bit);
    bit.animate(
      [{ transform: "translate(0, -20px) rotate(0deg)" }, { transform: `translate(${(Math.random() - 0.5) * 240}px, 105vh) rotate(${(Math.random() - 0.5) * 1440}deg)` }],
      { duration: 1600 + Math.random() * 1400, delay: Math.random() * 300, easing: "cubic-bezier(.3,.4,.6,1)", fill: "both" },
    );
  }
  setTimeout(() => layer.remove(), 3400);
}

async function openComposer(opts = {}) {
  const dlg = $("#composer");
  const { jobs } = await api("/api/jobs?limit=500");
  const { jobs: starred } = await api("/api/jobs?limit=500&starred=1");
  const all = new Map([...jobs, ...starred].map((j) => [j.id, j]));
  const isStar = (j) => !!j.starred || /[★*]/.test(j.title || ""); // a star in the name counts like a marked star
  const byName = [...all.values()].filter((j) => !j.starred && !j.archived && /[★*]/.test(j.title || "")); // listed in the side pool only; they join the timeline only when ticked V
  const edit = opts.edit || null; // a joined file whose order is being edited
  const project = opts.project || null; // a saved project: { id, name, state: { seq, name } }; its arrangement lives in the project, not in the draft
  let view = "timeline";
  try { view = localStorage.getItem("studio.cmpView") === "list" ? "list" : "timeline"; } catch {}
  let uid = 0;
  const mk = (jobId, index, trimStart = 0, trimEnd = 0, transition = "", transitionDur = 0.5) => ({ uid: ++uid, jobId, index, trimStart, trimEnd, transition, transitionDur });
  const videosOf = (j) => j.status === "done" ? j.outputs.map((o, i) => ({ j, o, i })).filter(({ o }) => o.kind === "video") : [];
  let seq = [];
  if (edit) {
    for (const src of edit.params.sources || []) {
      if (!all.has(src.jobId)) { try { all.set(src.jobId, await api(`/api/jobs/${src.jobId}`)); } catch { /* shown as missing */ } }
      seq.push(mk(src.jobId, src.index, src.trimStart || 0, src.trimEnd || 0, src.transition || "", src.transitionDur || 0.5));
    }
  } else if (project) {
    for (const src of project.state.seq || []) {
      if (!all.has(src.jobId)) { try { all.set(src.jobId, await api(`/api/jobs/${src.jobId}`)); } catch { /* shown as missing */ } }
      seq.push(mk(src.jobId, src.index, src.trimStart || 0, src.trimEnd || 0, src.transition || "", src.transitionDur || 0.5));
    }
  } else if (opts.preselect && all.get(opts.preselect)) {
    const f = videosOf(all.get(opts.preselect))[0];
    if (f) seq.push(mk(f.j.id, f.i));
  } else {
    seq = starred.flatMap((j) => videosOf(j).map(({ i }) => mk(j.id, i)));
  }
  let draftName = project ? project.state.name || "" : null;
  if (!project) try { // restore the saved arrangement (kept on the server, so it survives reloads)
    const d = (await api(`/api/composer-draft?edit=${encodeURIComponent(edit ? edit.id : "")}`)).draft;
    if (d && !opts.preselect && Array.isArray(d.seq)) {
      seq = d.seq.filter((x) => all.has(x.jobId)).map((x) => mk(x.jobId, x.index, x.trimStart || 0, x.trimEnd || 0, x.transition || "", x.transitionDur || 0.5));
      draftName = d.name ?? null;
    }
  } catch {}
  // back from splitting: each split file in the arrangement is replaced by its two parts, in the same place
  for (const sp of opts.splits || []) {
    const out = [];
    for (const it of seq) {
      if (it.jobId === sp.from) out.push(...sp.parts.map((pj, k) => mk(pj.id, 0, 0, 0, k ? "" : it.transition, it.transitionDur))); // the way in stays on the first part
      else out.push(it);
    }
    // a file split from the side list was not in the timeline yet: its parts go to the end of it
    if (!seq.some((it) => it.jobId === sp.from)) out.push(...sp.parts.filter((pj) => pj.outputs[0]?.kind === "video").map((pj) => mk(pj.id, 0)));
    seq = out;
    for (const pj of sp.parts) all.set(pj.id, pj);
  }
  let saveTimer = null;
  const draftBody = (draft) => JSON.stringify({ edit: edit ? edit.id : null, draft });
  const flushDraft = (draft) => {
    clearTimeout(saveTimer); saveTimer = null;
    if (project) { // a project keeps its arrangement for good: never cleared, also not after a join
      if (draft) try { fetch(`/api/projects/${project.id}`, { method: "PUT", headers: { "X-Studio": "1", "Content-Type": "application/json" }, body: JSON.stringify({ seq: draft.seq, fileName: draft.name, name: $("#cmpProjName")?.value }), keepalive: true }).catch(() => {}); } catch {}
      return;
    }
    try { fetch("/api/composer-draft", { method: "POST", headers: { "X-Studio": "1", "Content-Type": "application/json" }, body: draftBody(draft), keepalive: true }).catch(() => {}); } catch {}
  };
  const saveDraft = (now) => {
    if (built) return;
    clearTimeout(saveTimer);
    const go = () => flushDraft({ seq, name: $("#cmpName")?.value ?? "" });
    if (now === true) go(); else saveTimer = setTimeout(go, 200);
  };
  window.addEventListener("pagehide", () => { if (saveTimer) saveDraft(true); }, { once: true });
  let built = false; // after a successful join the saved arrangement is dropped
  dlg.onclose = () => { if (built) flushDraft(null); else saveDraft(true); };
  let sel = seq.length ? 0 : -1;       // the selected clip (its trim controls are open)
  let playing = -1;                    // the clip the preview is playing now
  const fileOf = (it) => { const j = all.get(it.jobId); const o = j && !j.deleted && j.outputs?.[it.index]; return o && o.kind === "video" ? { j, o, i: it.index } : null; };
  const poolFiles = () => [...all.values()].flatMap(videosOf);
  const meta = {}; // "jobId:index" -> { fps, duration, bytes }
  const keyOf = (it) => `${it.jobId}:${it.index}`;
  const ensureMeta = async (it) => {
    const k = keyOf(it);
    if (meta[k] || !fileOf(it)) return;
    meta[k] = { fps: 30, duration: 0, bytes: 0, loading: true };
    try { meta[k] = await api("/api/probe", { method: "POST", body: { jobId: it.jobId, index: it.index } }); } catch { meta[k] = { fps: 30, duration: 0, bytes: 0 }; }
    refreshTotals();
    renderSeq();
  };
  const frames = (it) => { const m = meta[keyOf(it)]; return m ? Math.round(m.duration * m.fps) : 0; };
  const keptSeconds = (it) => { const m = meta[keyOf(it)]; return m && m.duration ? Math.max(0, (frames(it) - it.trimStart - it.trimEnd) / m.fps) : 0; };

  // undo history
  const undo = [];
  const remember = () => { undo.push(JSON.stringify(seq)); if (undo.length > COMPOSER_UNDO_MAX) undo.shift(); syncButtons(); };
  const doUndo = () => { if (!undo.length) return; seq = JSON.parse(undo.pop()); sel = Math.min(sel, seq.length - 1); stopPlay(); renderSeq(); refreshTotals(); syncButtons(); };

  const nameOf = (f) => `${f.j.title || (f.j.prompt || f.o.path).slice(0, 50)}${f.j.outputs.length > 1 ? ` (${f.i + 1})` : ""}`;
  const fmtDur = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
  const fmtMB = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

  dlg.innerHTML = `
    <div class="cmp" data-view="${view}">
      <div class="cmp-head">
        <h2>${edit ? `עריכת חיבור: ${esc(edit.title || "")}` : project ? `פרויקט <input id="cmpProjName" class="cmp-projname" type="text" value="${esc(project.name)}" aria-label="שם הפרויקט" title="שם הפרויקט (לא שם הקובץ שיווצר)">` : "חיבור קבצים"}</h2>
        <span id="cmpTotals" class="cmp-totals"></span>
        <div class="cmp-toggle" role="group" aria-label="תצוגה">
          <button type="button" data-view="timeline" title="הקליפים בשורה אחת, כמו בתוכנת עריכה">ציר זמן</button>
          <button type="button" data-view="list" title="רשימה ממוספרת וברורה">רשימה</button>
        </div>
        <div class="cmp-head-actions">
          ${edit ? "" : `<button class="ghost" id="cmpSaveAs" type="button" title="${project ? "יוצר עותק של הסידור הנוכחי כפרויקט חדש. הפרויקט הזה נשמר אוטומטית עם כל שינוי" : "שומר את הסידור כפרויקט בשם, כדי לחזור אליו אחר כך"}">${project ? "שמירת עותק בשם" : "שמירה כפרויקט"}</button>`}
          ${project ? `<button class="ghost" id="cmpProjList" type="button">הפרויקטים שלי</button>` : ""}
          <button class="ghost" id="cmpUndo" type="button" title="ביטול הפעולה האחרונה בסידור (Ctrl+Z)">↶ ביטול</button>
          <button class="ghost" id="cmpSplit" type="button" title="פיצול הקליפ הנבחר לשני קבצים (או בחירת קובץ לפיצול)">פיצול</button>
          <button class="ghost" id="cmpClose" type="button" aria-label="חזרה">→ חזרה</button>
          ${edit ? `<button class="ghost" id="cmpNew" type="button">שמירה כקובץ חדש</button><button class="primary" id="cmpUpdate" type="button" title="בונה את אותו קובץ מחדש בסדר החדש, בלי ליצור קובץ נוסף">עדכון הקובץ</button>` : `<button class="primary" id="cmpNew" type="button">חיבור לקובץ אחד</button>`}
        </div>
      </div>
      <p id="cmpErr" class="error" hidden></p>
      <p id="cmpBusy" class="cmp-busy" role="status" hidden></p>
      <div class="cmp-body">
        <div class="cmp-preview">
          <video id="cmpPlayer" controls playsinline dir="ltr"></video>
          <button class="cmp-playall" id="cmpPlayAll" type="button">▶ נגן הכול</button>
          <span id="cmpNow" class="cmp-now"></span>
        </div>
        <div id="cmpTrim" class="cmp-trim"></div>
        <section class="cmp-seqwrap">
          <div class="cmp-main-bar">
            <h3>הסדר בסרט (<span id="cmpCount">0</span>)</h3>
            <label class="cmp-name">שם הקובץ <input id="cmpName" type="text" placeholder="לא חובה" value="${edit ? esc(edit.title || "") : ""}"></label>
          </div>
          <p class="note cmp-hint">גררי קליפ כדי לשנות סדר, או גררי אליו קובץ מהצד או מהמחשב. הכפתור שבין שני קליפים קובע איך עוברים מאחד לשני.</p>
          <div id="cmpSeq" class="cmp-seq"></div>
        </section>
        <dialog id="cmpTx" class="cmp-txdlg" aria-labelledby="cmpTxTitle">
          <h3 id="cmpTxTitle"></h3>
          <label class="field"><span>מעבר</span><select id="cmpTxType"><option value="">חיתוך ישיר</option>${TRANSITIONS.map(([group, list]) => `<optgroup label="${group}">${list.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</optgroup>`).join("")}</select></label>
          <label class="field"><span>אורך</span><select id="cmpTxDur"><option value="0.25">רבע שנייה</option><option value="0.5">חצי שנייה</option><option value="1">שנייה</option></select></label>
          <video id="cmpTxVideo" controls playsinline loop dir="ltr" hidden></video>
          <p class="error" id="cmpTxErr" hidden></p>
          <div class="cmp-tx-actions"><button type="button" class="ghost" id="cmpTxShow">הצגה</button><button type="button" class="ghost" id="cmpTxAll">החל על כולם</button><button type="button" class="primary" id="cmpTxClose">סגירה</button></div>
        </dialog>
        <aside class="cmp-lib">
          <div class="cmp-side-head"><h3>הקבצים שלך</h3><button type="button" class="ghost" id="cmpImport" title="הוספת קבצי וידאו מהמחשב. אפשר גם לגרור אותם לציר">ייבוא מהמחשב</button><input type="file" id="cmpImportInput" multiple hidden accept="video/*"><label><input type="checkbox" id="cmpOnlyStar" ${starred.length || byName.length ? "checked" : ""}> רק ★</label></div>
          <p class="note">קבצים שסומנו בכוכב נכנסים לציר אוטומטית. קבצים שיש כוכב (★ או *) בשם שלהם מופיעים כאן, ונכנסים לציר רק אחרי סימון V.</p>
          <div id="cmpPool" class="cmp-pool"></div>
        </aside>
      </div>
    </div>`;

  const root = dlg.querySelector(".cmp");
  const player = $("#cmpPlayer");
  const seqBox = $("#cmpSeq");
  let chain = false;
  const stopPlay = () => { chain = false; playing = -1; player.pause(); markPlaying(); $("#cmpPlayAll").textContent = "▶ נגן הכול"; $("#cmpNow").textContent = ""; };
  const markPlaying = () => seqBox.querySelectorAll(".cmp-item").forEach((c) => c.classList.toggle("playing", Number(c.dataset.n) === playing));
  const showErr = (m) => { $("#cmpErr").hidden = !m; $("#cmpErr").textContent = m || ""; };

  function refreshTotals() {
    const secs = seq.reduce((n, it, i) => n + keptSeconds(it) - (i && it.transition ? it.transitionDur : 0), 0);
    const bytes = seq.reduce((n, it) => { const m = meta[keyOf(it)]; return n + (m && m.duration ? m.bytes * (keptSeconds(it) / m.duration) : 0); }, 0);
    const pending = seq.some((it) => fileOf(it) && !(meta[keyOf(it)] && meta[keyOf(it)].duration));
    $("#cmpTotals").textContent = seq.length ? `סה"כ ${fmtDur(secs)} · כ-${fmtMB(bytes)}${pending ? " (מחשב…)" : ""}` : "";
    $("#cmpCount").textContent = seq.length;
  }
  function syncButtons() {
    const missing = seq.some((it) => !fileOf(it));
    const ok = seq.length >= 1 && !missing;
    $("#cmpNew").disabled = !ok;
    if (!edit) $("#cmpNew").textContent = seq.length === 1 ? "ייצוא לקובץ" : "חיבור לקובץ אחד";
    if ($("#cmpUpdate")) $("#cmpUpdate").disabled = !ok;
    $("#cmpUndo").disabled = !undo.length;
    $("#cmpPlayAll").disabled = !seq.some((it) => fileOf(it));
    showErr(missing ? "בחיבור יש קובץ שנמחק או לא נמצא. הסירי אותו כדי להמשיך." : "");
  }

  // ---- trimming and moving: one set of actions for both views ----
  const setTrim = (n, which, value) => {
    const it = seq[n];
    const total = frames(it);
    let v = Math.max(0, Math.floor(Number(value) || 0));
    const other = which === "start" ? it.trimEnd : it.trimStart;
    if (total) v = Math.min(v, Math.max(0, total - other - 1)); // always keep at least one frame
    if ((which === "start" ? it.trimStart : it.trimEnd) === v) return renderSeq();
    remember();
    if (which === "start") it.trimStart = v; else it.trimEnd = v;
    stopPlay(); renderSeq(); refreshTotals();
    showEdge(n, which);
  };
  // after a trim change the preview shows the first / last frame that is now kept, so the cut can be judged by eye
  const showEdge = async (n, which) => {
    const it = seq[n], f = it && fileOf(it);
    if (!f) return;
    await ensureMeta(it);
    const m = meta[keyOf(it)] || { fps: 30 };
    const t = which === "start" ? it.trimStart / m.fps : Math.max(0, (frames(it) - it.trimEnd - 1) / m.fps);
    const go = () => { player.pause(); player.currentTime = t + 0.001; };
    if (player.dataset.src === f.o.url) go();
    else { player.dataset.src = f.o.url; player.src = f.o.url; player.onloadedmetadata = () => { player.onloadedmetadata = null; go(); }; }
  };
  const moveClip = (n, d) => { if (n + d < 0 || n + d >= seq.length) return; remember(); [seq[n], seq[n + d]] = [seq[n + d], seq[n]]; if (sel === n) sel = n + d; stopPlay(); renderSeq(); };
  const leaveToSplit = (jobId) => { saveDraft(true); splitReturn = { edit, splits: [], project: project && { ...project, state: { seq: items(), name: $("#cmpName")?.value ?? "" } } }; quietClose(dlg); openSplit(jobId).catch((e) => alert(e.message)); };
  const splitFrom = (it) => { if (it) leaveToSplit(it.jobId); };
  const renameFrom = async (it) => {
    const j = it && all.get(it.jobId); if (!j) return;
    const title = prompt("שם חדש לקובץ (ריק = חזרה להצגת הפרומפט):", j.title ?? "");
    if (title == null) return;
    try {
      await api(`/api/jobs/${j.id}/rename`, { method: "POST", body: { title } });
      j.title = title || null;
      loadJobs.sig = null;
      renderSeq(); renderPool();
    } catch (e) { alert(e.message); }
  };
  const removeClip = (n) => { remember(); seq.splice(n, 1); sel = Math.min(sel, seq.length - 1); stopPlay(); renderSeq(); refreshTotals(); };
  const trimHtml = (it, n) => {
    const step = (which, v) => `<button type="button" class="ghost" data-trim="${which}" data-d="-1" data-n="${n}" aria-label="פחות">−</button><input type="number" min="0" value="${v}" data-trimval="${which}" data-n="${n}" aria-label="פריימים לקיצוץ"><button type="button" class="ghost" data-trim="${which}" data-d="1" data-n="${n}" aria-label="יותר">+</button>`;
    return `<span>בלי פריימים בהתחלה</span>${step("start", it.trimStart)}<span>בסוף</span>${step("end", it.trimEnd)}`;
  };
  const infoText = (it) => { const m = meta[keyOf(it)]; return m && m.duration ? `${keptSeconds(it).toFixed(2)} שנ׳ מתוך ${m.duration.toFixed(2)} · ${Math.round(m.fps * 100) / 100} פריימים לשנייה` : "טוען…"; };

  // ---- drag and drop (clips reorder; library files insert) ----
  let drag = null;
  const insertIndex = (e) => {
    const items = [...seqBox.querySelectorAll(".cmp-item")];
    const horizontal = view === "timeline";
    const rtl = getComputedStyle(seqBox).direction === "rtl";
    const n = items.findIndex((c) => {
      const r = c.getBoundingClientRect();
      if (!horizontal) return e.clientY < r.top + r.height / 2;
      const mid = r.left + r.width / 2;
      return rtl ? e.clientX > mid : e.clientX < mid; // in a right-to-left row, "before" is to the right
    });
    return n === -1 ? items.length : n;
  };
  const clearMarks = () => { seqBox.querySelectorAll(".drop-before").forEach((x) => x.classList.remove("drop-before")); seqBox.classList.remove("drop-end"); };
  // ---- files from this computer: imported into the library, then added to the timeline ----
  const hasOsFiles = (e) => !drag && [...(e.dataTransfer?.types || [])].includes("Files");
  async function importLocal(list, at) {
    const vids = list.filter((f) => (f.type || "").startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv)$/i.test(f.name));
    const skipped = list.filter((f) => !vids.includes(f)).map((f) => f.name);
    const failed = [];
    const btn = $("#cmpImport");
    btn.disabled = true;
    let pos = at ?? seq.length;
    let first = true;
    for (const [n, f] of vids.entries()) {
      btn.textContent = `מייבא ${n + 1} מתוך ${vids.length}…`;
      try {
        const j = await api("/api/import", { method: "POST", body: f, headers: { "Content-Type": f.type || "application/octet-stream", "X-Filename": encodeURIComponent(f.name) } });
        all.set(j.id, j);
        if (first) { remember(); first = false; }
        seq.splice(pos, 0, mk(j.id, 0));
        sel = pos;
        ensureMeta(seq[pos]);
        pos++;
        renderSeq(); refreshTotals();
      } catch (err) { failed.push(`${f.name}: ${err.message}`); }
    }
    btn.disabled = false;
    btn.textContent = "ייבוא מהמחשב";
    if (vids.length) { stopPlay(); renderPool(); }
    const msg = [skipped.length ? `לא וידאו, לא יובאו: ${skipped.join(", ")}` : "", failed.length ? `חלק מהקבצים לא יובאו:\n${failed.join("\n")}` : ""].filter(Boolean).join("\n");
    showErr(msg);
  }
  $("#cmpImport").onclick = () => $("#cmpImportInput").click();
  $("#cmpImportInput").onchange = (e) => { const l = [...e.target.files]; e.target.value = ""; if (l.length) importLocal(l); };
  const poolBox = $("#cmpPool");
  poolBox.ondragover = (e) => { if (hasOsFiles(e)) { e.preventDefault(); poolBox.classList.add("over"); } };
  poolBox.ondragleave = () => poolBox.classList.remove("over");
  poolBox.ondrop = (e) => { if (!hasOsFiles(e)) return; e.preventDefault(); poolBox.classList.remove("over"); importLocal([...e.dataTransfer.files]); };

  seqBox.ondragover = (e) => {
    if (hasOsFiles(e)) { e.preventDefault(); clearMarks(); const n = insertIndex(e); const it = seqBox.querySelectorAll(".cmp-item"); if (n < it.length) it[n].classList.add("drop-before"); else seqBox.classList.add("drop-end"); return; }
    if (!drag) return;
    e.preventDefault();
    clearMarks();
    const n = insertIndex(e);
    const items = seqBox.querySelectorAll(".cmp-item");
    if (n < items.length) items[n].classList.add("drop-before"); else seqBox.classList.add("drop-end");
  };
  seqBox.ondragleave = (e) => { if (!seqBox.contains(e.relatedTarget)) clearMarks(); };
  seqBox.ondrop = (e) => {
    if (hasOsFiles(e)) { e.preventDefault(); const n = insertIndex(e); clearMarks(); importLocal([...e.dataTransfer.files], n); return; }
    if (!drag) return;
    e.preventDefault();
    const n = insertIndex(e);
    clearMarks();
    remember();
    if (drag.from === "seq") {
      const [it] = seq.splice(drag.i, 1);
      const at = n > drag.i ? n - 1 : n;
      seq.splice(at, 0, it);
      sel = at;
    } else {
      seq.splice(n, 0, mk(drag.jobId, drag.index));
      sel = n;
      ensureMeta(seq[n]);
    }
    drag = null;
    stopPlay(); renderSeq(); refreshTotals();
  };

  let poolSig = null;
  function renderSeq() {
    if (!built) saveDraft(); // every change (V on/off, order, trim, add, remove) is kept at once
    const sig = seq.map(keyOf).join("|");
    if (sig !== poolSig && $("#cmpPool").dataset.ready) { poolSig = sig; renderPool(); } else updatePicked();
    root.dataset.view = view;
    root.querySelectorAll(".cmp-toggle button").forEach((b) => b.classList.toggle("on", b.dataset.view === view));
    seqBox.classList.remove("drop-end");
    seqBox.className = `cmp-seq ${view === "timeline" ? "cmp-tl" : "cmp-ls"}`;
    seqBox.innerHTML = seq.length ? seq.map((it, n) => {
      const f = fileOf(it);
      if (!f) return `<div class="cmp-item cmp-missing" data-n="${n}"><span class="num">${n + 1}</span><b>קובץ שנמחק או לא נמצא</b><button type="button" class="ghost" data-rm="${n}">הסרה ×</button></div>`;
      const thumb = `<div class="th"><video src="${f.o.url}#t=0.1" preload="metadata" muted data-nospace></video><span class="num">${n + 1}</span></div>`;
      const cls = `cmp-item${n === sel ? " sel" : ""}${n === playing ? " playing" : ""}`;
      if (view === "timeline") return `
        <div class="${cls} cmp-tile" draggable="true" data-n="${n}" title="גרירה לשינוי סדר">
          ${thumb}<b dir="auto">${esc(nameOf(f))}</b><span class="note">${keptSeconds(it) ? `${keptSeconds(it).toFixed(1)} שנ׳` : "טוען…"}</span>
        </div>`;
      return `
        <div class="${cls} cmp-row" draggable="true" data-n="${n}">
          <div class="row-main">
            <span class="grip" aria-hidden="true" title="גרירה לשינוי סדר">⋮⋮</span>${thumb}
            <div class="info"><b dir="auto">${esc(nameOf(f))}</b><span class="note">${infoText(it)}</span></div>
            <button type="button" class="ghost" data-play="${n}" aria-label="נגינה" title="נגן קליפ זה">▶</button>
            <button type="button" class="ghost ${n === sel ? "on" : ""}" data-select="${n}">קיצוץ</button>
            <button type="button" class="ghost" data-csplit="${n}" title="פיצול הקובץ לשני קבצים">פיצול</button>
            <button type="button" class="ghost" data-cren="${n}" title="שינוי שם הקובץ">שם</button>
            <button type="button" class="ghost" data-up="${n}" ${n === 0 ? "disabled" : ""} aria-label="העלאה" title="למעלה">↑</button>
            <button type="button" class="ghost" data-down="${n}" ${n === seq.length - 1 ? "disabled" : ""} aria-label="הורדה" title="למטה">↓</button>
            <button type="button" class="ghost" data-rm="${n}" aria-label="הסרה" title="הסרה מהחיבור">×</button>
          </div>
          ${n === sel ? `<div class="trim">${trimHtml(it, n)}</div>` : ""}
        </div>`;
    }).join("") : `<div class="empty">אין עדיין קליפים. לחצי על "הוספה" ליד קובץ, או גררי אותו לכאן.</div>`;

    // between every two clips: the transition into the second one
    seqBox.querySelectorAll(".cmp-item").forEach((c) => {
      const n = Number(c.dataset.n);
      if (!n) return;
      const name = TRANSITION_NAMES[seq[n].transition] || "חיתוך";
      c.insertAdjacentHTML("beforebegin", `<button type="button" class="ghost cmp-tx ${seq[n].transition ? "on" : ""}" data-tx="${n}" title="מעבר בין קליפ ${n} לקליפ ${n + 1}: ${name}">⇄ ${name}</button>`);
    });
    seqBox.querySelectorAll("[data-tx]").forEach((b) => (b.onclick = () => openTransition(Number(b.dataset.tx))));

    // the timeline view keeps the selected clip's controls in one bar under the preview
    const trimBox = $("#cmpTrim");
    const selIt = seq[sel];
    if (view === "timeline" && selIt && fileOf(selIt)) {
      trimBox.hidden = false;
      trimBox.innerHTML = `<b>קיצוץ קליפ ${sel + 1}</b><div class="trim">${trimHtml(selIt, sel)}</div><span class="note cmp-keep">${infoText(selIt)}</span>
        <span class="cmp-trim-actions"><button type="button" class="ghost" data-csplit="${sel}" title="פיצול הקובץ לשני קבצים">פיצול</button><button type="button" class="ghost" data-cren="${sel}" title="שינוי שם הקובץ">שינוי שם</button><button type="button" class="ghost" data-up="${sel}" ${sel === 0 ? "disabled" : ""}>הקדם</button><button type="button" class="ghost" data-down="${sel}" ${sel === seq.length - 1 ? "disabled" : ""}>דחה</button><button type="button" class="ghost" data-rm="${sel}">הסרה ×</button></span>`;
    } else { trimBox.hidden = true; trimBox.innerHTML = ""; }

    seqBox.querySelectorAll(".cmp-item[draggable]").forEach((c) => {
      c.ondragstart = (e) => { drag = { from: "seq", i: Number(c.dataset.n) }; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", "seq"); c.classList.add("dragging"); };
      c.ondragend = () => { drag = null; c.classList.remove("dragging"); clearMarks(); };
      c.onclick = (e) => { if (e.target.closest("button, input")) return; selectClip(Number(c.dataset.n)); };
    });
    for (const scope of [seqBox, trimBox]) {
      scope.querySelectorAll("[data-csplit]").forEach((b) => (b.onclick = () => splitFrom(seq[Number(b.dataset.csplit)])));
      scope.querySelectorAll("[data-cren]").forEach((b) => (b.onclick = () => renameFrom(seq[Number(b.dataset.cren)])));
      scope.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => removeClip(Number(b.dataset.rm))));
      scope.querySelectorAll("[data-up]").forEach((b) => (b.onclick = () => moveClip(Number(b.dataset.up), -1)));
      scope.querySelectorAll("[data-down]").forEach((b) => (b.onclick = () => moveClip(Number(b.dataset.down), 1)));
      scope.querySelectorAll("[data-trim]").forEach((b) => (b.onclick = () => { const n = Number(b.dataset.n); const it = seq[n]; setTrim(n, b.dataset.trim, (b.dataset.trim === "start" ? it.trimStart : it.trimEnd) + Number(b.dataset.d)); }));
      scope.querySelectorAll("[data-trimval]").forEach((i) => (i.onchange = () => setTrim(Number(i.dataset.n), i.dataset.trimval, i.value)));
    }
    seqBox.querySelectorAll("[data-play]").forEach((b) => (b.onclick = () => selectClip(Number(b.dataset.play))));
    seqBox.querySelectorAll("[data-select]").forEach((b) => (b.onclick = () => { sel = sel === Number(b.dataset.select) ? -1 : Number(b.dataset.select); renderSeq(); }));
    seq.forEach(ensureMeta);
    syncButtons();
  }

  // V = the file is in the timeline. Ticking adds it at the end, unticking removes every copy of it.
  function updatePicked() {
    const inSeq = new Set(seq.map(keyOf));
    $("#cmpPool").querySelectorAll("[data-pick]").forEach((c) => { c.checked = inSeq.has(`${c.dataset.job}:${c.dataset.idx}`); });
  }
  function togglePick(c) {
    const k = `${c.dataset.job}:${c.dataset.idx}`;
    remember();
    if (c.checked) { if (!seq.some((it) => keyOf(it) === k)) seq.push(mk(c.dataset.job, Number(c.dataset.idx))); sel = seq.findIndex((it) => keyOf(it) === k); }
    else { stopPlay(); seq = seq.filter((it) => keyOf(it) !== k); sel = Math.min(sel, seq.length - 1); }
    renderSeq(); refreshTotals();
    if (c.checked) seqBox.lastElementChild?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" }); // show the new clip at the end
  }

  function renderPool() {
    $("#cmpPool").dataset.ready = "1";
    poolSig = seq.map(keyOf).join("|");
    const only = $("#cmpOnlyStar").checked;
    const keyF = (f) => `${f.j.id}:${f.i}`;
    const order = new Map(); seq.forEach((it, n) => { if (!order.has(keyOf(it))) order.set(keyOf(it), n); });
    const base = poolFiles().filter(({ j }) => !only || isStar(j) || [...order.keys()].some((k) => k.startsWith(`${j.id}:`)));
    // organised automatically: files in the timeline first, in timeline order; then the rest as they were
    const files = [...base.filter((f) => order.has(keyF(f))).sort((a, b) => order.get(keyF(a)) - order.get(keyF(b))), ...base.filter((f) => !order.has(keyF(f)))];
    const nIn = base.filter((f) => order.has(keyF(f))).length;
    const head = (t) => `<div class="cmp-pool-head">${t}</div>`;
    const scroll = $("#cmpPool").scrollTop;
    $("#cmpPool").innerHTML = files.length ? files.map((f, n) => `${n === 0 && nIn ? head(`בציר (${nIn})`) : ""}${n === nIn && nIn && files.length > nIn ? head("שאר הקבצים") : ""}
      <div class="cmp-pool-item" draggable="true" data-n="${n}" title="${esc(nameOf(f))} — לחיצה: צפייה בגדול">
        <input type="checkbox" class="cmp-pick" data-pick="${n}" data-job="${f.j.id}" data-idx="${f.i}" aria-label="סימון V" title="V — מופיע בציר. בלי V — לא בציר.">
        <video src="${f.o.url}#t=0.1" preload="metadata" muted data-nospace title="${esc(nameOf(f))}"></video>
        <span class="cmp-pool-name" dir="auto" title="${esc(nameOf(f))}">${isStar(f.j) ? "★ " : ""}${esc(nameOf(f))}</span>
        <button type="button" class="ghost" data-psplit="${n}" title="פיצול הקובץ לשני קבצים">פיצול</button><button type="button" class="ghost" data-pren="${n}" title="שינוי שם הקובץ">שם</button>
      </div>`).join("") : `<div class="empty">${only ? "אין קבצים מסומנים בכוכב. בטלי את הסינון כדי לראות את כל הקבצים." : "אין קבצי וידאו בספרייה."}</div>`;
    $("#cmpPool").scrollTop = scroll;
    $("#cmpPool").querySelectorAll(".cmp-pool-item").forEach((el) => {
      const f = files[Number(el.dataset.n)];
      el.ondragstart = (e) => { drag = { from: "pool", jobId: f.j.id, index: f.i }; e.dataTransfer.effectAllowed = "copy"; e.dataTransfer.setData("text/plain", "pool"); };
      el.ondragend = () => { drag = null; clearMarks(); };
      el.querySelector("[data-pick]").onchange = (e) => togglePick(e.target);
      el.onclick = (e) => { // a click on the row (not on a button or the V box) shows the file big, in the main player
        if (e.target.closest("button, input, a")) return;
        stopPlay();
        player.dataset.src = f.o.url; player.src = f.o.url;
        player.play().catch(() => {});
        $("#cmpNow").textContent = `צפייה: ${nameOf(f)}`;
        player.scrollIntoView({ block: "nearest" });
      };
      el.querySelector("[data-pren]").onclick = () => renameFrom({ jobId: f.j.id });
      el.querySelector("[data-psplit]").onclick = () => { leaveToSplit(f.j.id); };
    });
    updatePicked();
  }

  // ---- preview: one player for both views; "play all" runs the clips in order between their trim points ----
  function selectClip(n) { sel = n; renderSeq(); playFrom(n, false); }
  async function playFrom(k, asChain) {
    const it = seq[k];
    const f = it && fileOf(it);
    if (!f) return stopPlay();
    await ensureMeta(it);
    const m = meta[keyOf(it)] || { fps: 30 };
    chain = asChain; playing = k;
    markPlaying();
    $("#cmpPlayAll").textContent = asChain ? "■ עצירה" : "▶ נגן הכול";
    $("#cmpNow").textContent = `קליפ ${k + 1} מתוך ${seq.length}`;
    const start = it.trimStart / m.fps;
    const go = () => { player.currentTime = start; player.play().catch(() => {}); };
    if (player.dataset.src === f.o.url) go();
    else { player.dataset.src = f.o.url; player.src = f.o.url; player.onloadedmetadata = () => { player.onloadedmetadata = null; go(); }; }
  }
  const nextClip = () => {
    if (!chain) return;
    let k = playing + 1;
    while (k < seq.length && !fileOf(seq[k])) k++;
    if (k >= seq.length) return stopPlay();
    sel = k; renderSeq();
    playFrom(k, true);
  };
  player.ontimeupdate = () => {
    if (playing < 0) return;
    const it = seq[playing];
    const m = it && meta[keyOf(it)];
    if (!m || !m.duration) return;
    const end = (frames(it) - it.trimEnd) / m.fps;
    if (player.currentTime >= end - 0.02) { if (chain) nextClip(); else player.pause(); }
  };
  player.onended = () => { if (chain) nextClip(); };
  $("#cmpPlayAll").onclick = () => { if (chain) return stopPlay(); const k = seq.findIndex((it) => fileOf(it)); if (k >= 0) { sel = k; renderSeq(); playFrom(k, true); } };

  // ---- actions ----
  const items = () => seq.map((it) => ({ jobId: it.jobId, index: it.index, trimStart: it.trimStart, trimEnd: it.trimEnd, ...(it.transition ? { transition: it.transition, transitionDur: it.transitionDur } : {}) }));

  // ---- transitions: how each clip enters, chosen on the button between two clips ----
  const txDlg = $("#cmpTx");
  let txAt = 0;
  let txRun = 0; // a sample that arrives after the choice changed is thrown away
  const txReset = () => {
    txRun++;
    const v = $("#cmpTxVideo");
    if (v.src) URL.revokeObjectURL(v.src);
    v.removeAttribute("src"); v.hidden = true;
    $("#cmpTxErr").hidden = true;
    $("#cmpTxShow").disabled = false; $("#cmpTxShow").textContent = "הצגה";
    $("#cmpTxDur").disabled = !$("#cmpTxType").value;
  };
  function openTransition(n) {
    txAt = n;
    stopPlay();
    $("#cmpTxTitle").textContent = `מעבר בין קליפ ${n} לקליפ ${n + 1}`;
    $("#cmpTxType").value = seq[n].transition;
    $("#cmpTxDur").value = String(seq[n].transitionDur);
    txReset();
    txDlg.showModal();
  }
  const applyTransition = (targets) => {
    remember();
    for (const it of targets) { it.transition = $("#cmpTxType").value; it.transitionDur = Number($("#cmpTxDur").value); }
    renderSeq(); refreshTotals(); txReset();
  };
  $("#cmpTxType").onchange = $("#cmpTxDur").onchange = () => applyTransition([seq[txAt]]);
  $("#cmpTxAll").onclick = () => { applyTransition(seq.slice(1)); $("#cmpTxAll").textContent = "הוחל על כולם ✓"; setTimeout(() => ($("#cmpTxAll") || {}).textContent = "החל על כולם", 1500); };
  $("#cmpTxShow").onclick = async () => {
    txReset();
    const run = txRun;
    const btn = $("#cmpTxShow");
    btn.disabled = true; btn.textContent = "מכין…";
    try {
      const res = await fetch("/api/join/preview", { method: "POST", headers: { "X-Studio": "1", "Content-Type": "application/json" }, body: JSON.stringify({ items: items(), at: txAt }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "ההצגה נכשלה");
      const blob = await res.blob();
      if (run !== txRun) return;
      const v = $("#cmpTxVideo");
      v.src = URL.createObjectURL(blob); v.hidden = false;
      v.play().catch(() => {});
    } catch (e) {
      if (run !== txRun) return;
      $("#cmpTxErr").hidden = false; $("#cmpTxErr").textContent = e.message;
    }
    btn.disabled = false; btn.textContent = "הצגה";
  };
  $("#cmpTxClose").onclick = () => txDlg.close();
  txDlg.onclose = () => { $("#cmpTxVideo").pause(); txReset(); };
  const build = async (btn, replaceId) => {
    const label = btn.textContent;
    dlg.querySelectorAll(".cmp-head-actions button").forEach((b) => (b.disabled = true));
    btn.textContent = seq.length === 1 ? "מייצא… (זה יכול לקחת כמה דקות)" : "מחבר… (זה יכול לקחת כמה דקות)";
    showErr("");
    // a new file gets confetti and a note; an in-place update stays where it was in the list, so no note there
    let shown;
    if (!replaceId) {
      $("#cmpBusy").textContent = "מייצא את הקובץ - תמצאו אותו בראש הרשימה של הקבצים";
      $("#cmpBusy").hidden = false;
      confetti(dlg);
      shown = new Promise((r) => setTimeout(r, 3000)); // a quick export must not hide the note before it is read
    }
    try {
      if (project) await api(`/api/projects/${project.id}`, { method: "PUT", body: { seq: items(), fileName: $("#cmpName").value } }); // the project stores exactly what is being joined
      await api("/api/join", { method: "POST", body: { items: items(), title: $("#cmpName").value, replaceId, projectId: project?.id } });
      built = true;
      flushDraft(null);
      await shown;
      loadJobs.sig = null;
      if (!btn.isConnected || !dlg.open) return; // left with Escape meanwhile: do not close or switch what is open now
      dlg.close();
      switchTab("library");
    } catch (e) {
      btn.textContent = label;
      $("#cmpBusy").hidden = true;
      dlg.querySelectorAll(".cmp-head-actions button").forEach((b) => (b.disabled = false));
      syncButtons();
      showErr(e.message);
    }
  };
  $("#cmpNew").onclick = (e) => build(e.currentTarget);
  if ($("#cmpUpdate")) $("#cmpUpdate").onclick = (e) => build(e.currentTarget, edit.id);
  $("#cmpUndo").onclick = doUndo;
  if ($("#cmpSaveAs")) $("#cmpSaveAs").onclick = async () => {
    const name = prompt("שם לפרויקט:", project ? `${project.name} (עותק)` : "");
    if (name == null) return;
    try {
      const p = await api("/api/projects", { method: "POST", body: { name, seq: items(), fileName: $("#cmpName").value } });
      saveDraft(true);
      quietClose(dlg);
      openComposer({ project: p }).catch((e) => alert(e.message));
    } catch (e) { showErr(e.message); }
  };
  if ($("#cmpProjList")) $("#cmpProjList").onclick = () => { saveDraft(true); quietClose(dlg); openProjects().catch((e) => alert(e.message)); };
  if ($("#cmpProjName")) $("#cmpProjName").onchange = async (e) => {
    try { const p = await api(`/api/projects/${project.id}`, { method: "PUT", body: { name: e.target.value } }); project.name = p.name; e.target.value = p.name; } catch (err) { showErr(err.message); }
  };
  $("#cmpClose").onclick = () => dlg.close();
  if (draftName !== null) $("#cmpName").value = draftName;
  $("#cmpName").addEventListener("input", () => { if (!built) saveDraft(); });
  $("#cmpSplit").onclick = () => { const f = seq[sel] && fileOf(seq[sel]); leaveToSplit(f ? f.j.id : undefined); };
  $("#cmpOnlyStar").onchange = renderPool;
  root.querySelectorAll(".cmp-toggle button").forEach((b) => (b.onclick = () => { view = b.dataset.view; try { localStorage.setItem("studio.cmpView", view); } catch {} renderSeq(); }));
  dlg.onkeydown = (e) => { if (!$("#cmpTx").open && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.target.closest?.("input[type=text], textarea")) { e.preventDefault(); doUndo(); } };

  renderSeq();
  renderPool();
  refreshTotals();
  syncButtons();
  dlg.dataset.route = project ? `#project-${project.id}` : edit ? `#join-edit-${edit.id}` : opts.preselect ? `#join-add-${opts.preselect}` : "#join";
  dlg.showModal();
  pushRoute(dlg);
}
// ---------------- projects ----------------
// The entry to the composer: saved projects (each its own film), a project made from a label, or the quick starred arrangement.
async function openProjects() {
  const dlg = $("#projectsDlg");
  const [{ projects }, { labels }] = await Promise.all([api("/api/projects"), api("/api/labels")]);
  const when = (t) => new Date(t).toLocaleString("he-IL");
  dlg.innerHTML = `
    <button class="close-x" id="projX" aria-label="סגירה">×</button>
    <div class="body">
      <h2>פרויקטי חיבור</h2>
      <p class="note">פרויקט הוא סרט אחד שמורכב מכמה קבצים מהספרייה. הסידור נשמר אוטומטית ונשאר גם אחרי החיבור, כך שאפשר לחזור ולשנות.</p>
      <div class="proj-new">
        <input id="projName" type="text" placeholder="שם לפרויקט חדש" aria-label="שם הפרויקט">
        <button class="primary" id="projNew" type="button">פרויקט חדש</button>
      </div>
      ${labels.length ? `<div class="proj-new">
        <select id="projLabel" aria-label="תווית">${labels.map((l) => `<option value="${esc(l.label)}">${esc(l.label)} (${l.count})</option>`).join("")}</select>
        <button class="ghost" id="projFromLabel" type="button" title="יוצר פרויקט מכל קבצי הווידאו עם התווית, לפי סדר היצירה">פרויקט מתווית</button>
      </div>` : ""}
      <div class="proj-list">
        ${projects.map((p) => `
          <div class="proj-row" data-id="${p.id}">
            <div class="proj-main" data-open="${p.id}"><b dir="auto">${esc(p.name)}</b><span class="proj-meta">${p.count} קליפים · עודכן ${esc(when(p.updated_at))}${p.joinedJobId ? ` · <a href="#file-${p.joinedJobId}" title="פתיחת הקובץ שנוצר מהחיבור האחרון">חובר ✓</a>` : ""}</span></div>
            <button class="ghost" data-open="${p.id}" type="button">פתיחה</button>
            <button class="ghost" data-dup="${p.id}" type="button">שכפול</button>
            <button class="ghost" data-del="${p.id}" data-name="${esc(p.name)}" type="button">מחיקה</button>
          </div>`).join("") || `<div class="empty">אין עדיין פרויקטים.</div>`}
      </div>
      <div class="actions"><button class="ghost" id="projQuick" type="button" title="הסידור הרגיל לפי הקבצים שסומנו בכוכב">חיבור מהיר (לפי כוכבים)</button></div>
    </div>`;
  const go = (project) => { quietClose(dlg); openComposer({ project }).catch((e) => alert(e.message)); };
  let creating = false;
  const create = async (body) => {
    if (creating) return;
    creating = true;
    try { go(await api("/api/projects", { method: "POST", body })); } catch (e) { creating = false; alert(e.message); }
  };
  $("#projX").onclick = () => dlg.close();
  $("#projNew").onclick = () => create({ name: $("#projName").value });
  if ($("#projFromLabel")) $("#projFromLabel").onclick = () => create({ label: $("#projLabel").value });
  $("#projQuick").onclick = () => { quietClose(dlg); openComposer().catch((e) => alert(e.message)); };
  dlg.querySelectorAll("[data-open]").forEach((el) => (el.onclick = async (e) => {
    if (e.target.closest("a")) return;
    try { go(await api(`/api/projects/${el.dataset.open}`)); } catch (err) { alert(err.message); }
  }));
  dlg.querySelectorAll("[data-dup]").forEach((b) => (b.onclick = async () => { try { await api("/api/projects", { method: "POST", body: { from: b.dataset.dup } }); openProjects(); } catch (e) { alert(e.message); } }));
  dlg.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    if (!confirm(`למחוק את הפרויקט "${b.dataset.name}"? הקובץ שנוצר ממנו, אם יש, לא יימחק.`)) return;
    try { await api(`/api/projects/${b.dataset.del}`, { method: "DELETE" }); openProjects(); } catch (e) { alert(e.message); }
  }));
  if (!dlg.open) { dlg.showModal(); pushRoute(dlg); }
}
$("#joinBtn").onclick = () => openProjects().catch((e) => alert(e.message));

// ---------------- split a file ----------------

async function openSplit(preselect) {
  const loadFiles = async () => {
    const { jobs } = await api("/api/jobs?limit=500");
    return jobs.filter((j) => j.status === "done").flatMap((j) => j.outputs.map((o, i) => ({ j, o, i })))
      .filter(({ o }) => o.kind === "video" || o.kind === "audio");
  };
  let files = await loadFiles();
  const dlg = $("#split");
  if (!files.length) {
    dlg.innerHTML = `<div class="body"><h2>פיצול קובץ</h2><p>אין עדיין קבצי וידאו או אודיו בספרייה.</p><div class="actions"><button class="ghost" id="splitClose">סגירה</button></div></div>`;
    $("#splitClose").onclick = () => dlg.close();
    dlg.dataset.route = "#split";
    dlg.showModal();
    return pushRoute(dlg);
  }
  const label = ({ j, o, i }) => `${j.title || (j.prompt || o.path).slice(0, 40)}${j.outputs.length > 1 ? ` (${i + 1})` : ""} · ${new Date(j.created_at).toLocaleDateString()}`;
  dlg.innerHTML = `
    <button class="close-x" id="splitX" aria-label="סגירה">×</button>
    <div class="body">
      <h2>פיצול קובץ</h2>
      <p>בחרי קובץ, עצרי את הנגן (רווח) בנקודה הרצויה ולחצי "פצל כאן". הקובץ ייחתך בדיוק במקום שבו עצרת. נשארים כאן, אפשר לצפות בכל קטע ולפצל אותו שוב.</p>
      <label class="field"><span>קובץ</span><div class="split-file-row"><select id="splitFile"></select><button class="ghost" id="splitRenameSrc" type="button" title="משנה את שם קובץ המקור, והשם החדש יחלחל לכל הקטעים שפוצלו ממנו">שינוי שם למקור</button></div></label>
      <div id="splitView" class="split-view"></div>
      <div class="split-row">
        <div class="split-time"><span class="note">נקודת הפיצול</span><b id="splitTime" dir="ltr">0.000</b> <span class="note">שניות</span></div>
        <button class="primary" id="splitHere" type="button">פצל כאן</button>
      </div>
      <p id="splitInfo" class="note"></p>
      <p class="note">חצים ימינה ושמאלה מזיזים פריים אחד (עם Shift: עשרה פריימים). הפיצול נעשה אחרי הפריים שמוצג. <span id="splitFps"></span></p>
      <p id="splitErr" class="error" hidden></p>
      <div id="splitResultsBox" hidden>
        <h3>הקטעים שנוצרו</h3>
        <div id="splitResults" class="split-results"></div>
      </div>
      <div class="actions"><button class="ghost" id="splitCancel">→ חזרה</button></div>
    </div>`;
  const fillSelect = (selectKey) => {
    $("#splitFile").innerHTML = files.map((f, n) => `<option value="${n}">${esc(label(f))}</option>`).join("");
    if (selectKey) { const n = files.findIndex((f) => f.j.id === selectKey); if (n >= 0) $("#splitFile").value = n; }
  };
  const cur = () => files[Number($("#splitFile").value)];
  const player = () => $("#splitView").firstElementChild;
  const fmt = (t) => (t || 0).toFixed(3);
  let fps = 30;
  const show = () => {
    const { o } = cur();
    $("#splitView").innerHTML = o.kind === "video" ? `<video src="${o.url}" controls playsinline></video>` : `<audio src="${o.url}" controls></audio>`;
    const p = player();
    fps = 30;
    if (o.kind === "video") api("/api/probe", { method: "POST", body: { jobId: cur().j.id, index: cur().i } }).then((r) => { fps = r.fps; $("#splitFps").textContent = `${fps.toFixed(fps % 1 ? 2 : 0)} פריימים לשנייה`; }).catch(() => {});
    $("#splitTime").textContent = fmt(0);
    p.addEventListener("loadedmetadata", () => { $("#splitInfo").textContent = `אורך הקובץ: ${p.duration.toFixed(2)} שניות`; });
    for (const ev of ["timeupdate", "seeked", "pause"]) p.addEventListener(ev, () => { $("#splitTime").textContent = fmt(p.currentTime); });
  };
  fillSelect(preselect);
  $("#splitFile").onchange = show;
  show();
  $("#splitX").onclick = $("#splitCancel").onclick = () => dlg.close();
  // Arrow keys step one frame (Shift: ten). Stops on the middle of a frame so the shown frame is the last one before the cut.
  dlg.onkeydown = (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.target.closest?.("input, textarea, select")) return;
    const p = player();
    if (!p || p.tagName !== "VIDEO" || !p.duration) return;
    e.preventDefault();
    e.stopPropagation();
    p.pause();
    const steps = (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 10 : 1);
    const frame = Math.floor(p.currentTime * fps + 1e-6) + steps;
    p.currentTime = Math.min(Math.max((frame + 0.5) / fps, 0), p.duration - 0.001);
  };
  // Rename the source: the new name flows into every part split from it.
  $("#splitRenameSrc").onclick = async () => {
    const { j } = cur();
    const name = prompt("שם חדש לקובץ המקור (השם יחלחל גם לקטעים שפוצלו ממנו):", j.title || "");
    if (name == null) return;
    try {
      await api(`/api/jobs/${j.id}/rename`, { method: "POST", body: { title: name, cascade: true } });
      files = await loadFiles();
      fillSelect(j.id);
      for (const el of $("#splitResults").querySelectorAll("[data-job]")) {
        const fresh = await api(`/api/jobs/${el.dataset.job}`);
        el.querySelector("b").textContent = fresh.title || "";
      }
    } catch (e) { alert(e.message); }
  };
  const err = (m) => { $("#splitErr").hidden = !m; $("#splitErr").textContent = m || ""; };

  $("#splitHere").onclick = async (e) => {
    const btn = e.currentTarget;
    btn.blur(); // so the space bar keeps controlling the player instead of pressing this button again
    const p = player();
    p.pause();
    const at = p.currentTime; // the exact position where the player was stopped
    const dur = p.duration;
    err("");
    if (!(at > 0.05)) return err("עצרי את הנגן אחרי תחילת הקובץ, בנקודה שבה רוצים לחתוך.");
    if (dur && at >= dur - 0.05) return err("נקודת הפיצול קרובה מדי לסוף הקובץ.");
    btn.disabled = true;
    btn.textContent = "מפצל…";
    try {
      const keep = cur().j.id;
      const { jobs } = await runTask("/api/split", { jobId: keep, index: cur().i, at }, (n) => (btn.textContent = `מפצל… ${n}%`));
      if (!btn.isConnected) { loadJobs.sig = null; return; } // the split screen was rebuilt meanwhile; the parts are in the library
      splitReturn?.splits.push({ from: keep, parts: jobs });
      files = await loadFiles();
      fillSelect(keep);
      $("#splitResultsBox").hidden = false;
      const card = (j) => `
        <div class="split-part" data-job="${j.id}">
          <b dir="auto">${esc(j.title)}</b>
          ${j.outputs[0].kind === "video" ? `<video src="${j.outputs[0].url}" controls playsinline preload="metadata"></video>` : `<audio src="${j.outputs[0].url}" controls></audio>`}
          <div class="split-part-actions"><button class="ghost" type="button" data-resplit="${j.id}">פיצול קטע זה</button><button class="ghost" type="button" data-rename="${j.id}">שינוי שם</button><a class="btn" href="${j.outputs[0].url}" download data-dl="${j.id}:0">הורדה למחשב</a><button class="ghost" type="button" data-archive="${j.id}">ארכיון</button><button class="ghost" type="button" data-delete="${j.id}">מחיקה</button></div>
        </div>`;
      const isVideo = jobs[0].outputs[0].kind === "video";
      $("#splitResults").insertAdjacentHTML("afterbegin", `
        <div class="split-pair" data-a="${jobs[0].id}">
          <div class="split-pair-head">נקודת הפיצול: <b dir="ltr" class="pair-at">${jobs[0].params.at.toFixed(3)}</b> שניות</div>
          <div class="split-pair-parts">${card(jobs[0])}${card(jobs[1])}</div>
          ${isVideo ? `<div class="split-pair-actions">
            <button class="ghost" type="button" data-shift="-1" title="הפריים האחרון של קטע 1 עובר לתחילת קטע 2">◀ פריים אחד מקטע 1 לקטע 2</button>
            <button class="ghost" type="button" data-shift="1" title="הפריים הראשון של קטע 2 עובר לסוף קטע 1">פריים אחד מקטע 2 לקטע 1 ▶</button>
          </div>` : ""}
          <p class="note pair-msg" role="status" hidden></p>
          <p class="error pair-err" hidden></p>
        </div>`);
      const pair = $("#splitResults").firstElementChild;
      // Rest the players on the two sides of the cut: part 1 on its last frame, part 2 on its first. Otherwise a moved frame can't be seen.
      const showCut = (pairJobs) => pairJobs.forEach((j, k) => {
        const v = pair.querySelector(`[data-job="${j.id}"] video`);
        if (!v) return;
        const seek = () => { v.currentTime = k === 0 ? Math.max(0, (j.params.frame - 0.5) / fps) : 0.001; };
        if (v.readyState >= 1) seek(); else v.addEventListener("loadedmetadata", seek, { once: true });
      });
      showCut(jobs);
      pair.querySelectorAll("[data-resplit]").forEach((b) => (b.onclick = () => {
        fillSelect(b.dataset.resplit);
        show();
        $("#splitView").scrollIntoView({ block: "center" });
      }));
      pair.querySelectorAll("[data-rename]").forEach((b) => (b.onclick = async () => {
        const el = pair.querySelector(`[data-job="${b.dataset.rename}"]`);
        const name = prompt("שם חדש לקטע הזה:", el.querySelector("b").textContent);
        if (name == null) return;
        try {
          await api(`/api/jobs/${b.dataset.rename}/rename`, { method: "POST", body: { title: name } });
          el.querySelector("b").textContent = name.trim() || (await api(`/api/jobs/${b.dataset.rename}`)).title || "";
          const keep = cur().j.id;
          files = await loadFiles();
          fillSelect(keep);
        } catch (e4) { alert(e4.message); }
      }));
      // Keeps the file list in step after a part was archived or deleted.
      const reload = async () => {
        const keep = cur()?.j.id;
        files = await loadFiles();
        fillSelect(keep);
        if (files.length && cur().j.id !== keep) show(); // the file in the player is gone
        if (!files.length) $("#splitView").innerHTML = "";
      };
      pair.querySelectorAll("[data-archive]").forEach((b) => (b.onclick = async () => {
        const on = b.textContent === "ארכיון";
        if (await archiveJob(b.dataset.archive, on)) b.textContent = on ? "שחזור מהארכיון" : "ארכיון";
      }));
      pair.querySelectorAll("[data-delete]").forEach((b) => (b.onclick = async () => {
        const id = b.dataset.delete;
        if (!(await deleteJob(id))) return;
        const el = pair.querySelector(`[data-job="${id}"]`);
        el.removeAttribute("data-job");
        el.innerHTML = `<p class="note">הקטע נמחק</p>`;
        pair.querySelectorAll("[data-shift]").forEach((x) => (x.disabled = true)); // moving a frame needs both parts
        if (splitReturn) { // going back to the composer must not bring the deleted part along
          splitReturn.splits.forEach((sp) => (sp.parts = sp.parts.filter((p) => p.id !== id)));
          splitReturn.splits = splitReturn.splits.filter((sp) => sp.parts.length);
        }
        await reload().catch((e) => err(e.message));
      }));
      pair.querySelectorAll("[data-shift]").forEach((b) => (b.onclick = async () => {
        const buttons = pair.querySelectorAll("[data-shift]");
        const perr = pair.querySelector(".pair-err");
        perr.hidden = true;
        buttons.forEach((x) => (x.disabled = true));
        const deletes = pair.querySelectorAll("[data-delete]");
        deletes.forEach((x) => (x.disabled = true));
        b.blur();
        const msg = pair.querySelector(".pair-msg");
        msg.hidden = false;
        msg.textContent = "מזיז פריים…";
        try {
          const r = await runTask("/api/split/shift", { id: pair.dataset.a, direction: Number(b.dataset.shift) }, (n) => (msg.textContent = `מזיז פריים… ${n}%`));
          const bust = `?v=${Date.now()}`; // same file name, new content: make the players reload it
          r.jobs.forEach((j) => {
            const v = pair.querySelector(`[data-job="${j.id}"] video`);
            if (v) { v.src = j.outputs[0].url + bust; v.load(); }
          });
          showCut(r.jobs);
          msg.textContent = `הפריים עבר. בקטע 1 יש עכשיו ${r.jobs[0].params.frame} פריימים. קטע 1 מוצג על הפריים האחרון שלו, וקטע 2 על הראשון.`;
          pair.querySelector(".pair-at").textContent = r.jobs[0].params.at.toFixed(3);
          files = await loadFiles();
        } catch (e3) {
          msg.hidden = true;
          perr.hidden = false;
          perr.textContent = e3.message;
        } finally {
          const gone = pair.querySelectorAll("[data-job]").length < 2;
          buttons.forEach((x) => (x.disabled = gone));
          deletes.forEach((x) => (x.disabled = false));
        }
      }));
    } catch (e2) {
      err(e2.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "פצל כאן";
    }
  };
  dlg.dataset.route = preselect ? `#split-${preselect}` : "#split";
  dlg.showModal();
  pushRoute(dlg);
}
$("#splitBtn").onclick = () => openSplit().catch((e) => alert(e.message));

// ---------------- detail ----------------

async function openDetail(id) {
  const j = await api(`/api/jobs/${id}`);
  const dlg = $("#detail");
  const video = j.outputs.find((o) => o.kind === "video");
  dlg.innerHTML = `
    <button class="close-x" data-act="close" title="סגירה (Esc)" aria-label="סגירה">×</button>
    <div class="detail">
      <div class="viewer">${j.outputs.map((o) => o.kind === "video" ? `<video src="${o.url}" controls autoplay playsinline></video>` : o.kind === "audio" ? `<audio src="${o.url}" controls autoplay style="width:min(420px,90%)"></audio>` : mediaTag(o)).join("") || `<div class="empty">${esc(j.status)}</div>`}</div>
      <div class="side">
        <div><span class="status ${j.status}">${heStatus(j.status)}</span> · <b>${esc(j.model)}</b><span id="detTitle">${j.title ? ` · ${esc(j.title)}` : ""}</span></div>
        <div class="meta">${j.cost_actual != null ? `עלות ${usd(j.cost_actual)} (בפועל)` : `עלות ~${usd(j.cost_estimate)} (אומדן)`} · ${new Date(j.created_at).toLocaleString()}</div>
        ${j.error ? `<div class="error">${esc(j.error)}</div>` : ""}
        ${j.brief ? `<div class="meta">הטקסט המקורי שלי</div><button type="button" class="ghost copybtn" data-next title="העתקת הטקסט ללוח">העתקה</button><pre dir="auto">${esc(j.brief)}</pre><div class="meta">פרומפט באנגלית</div>` : ""}
        ${j.prompt ? `<button type="button" class="ghost copybtn" data-next title="העתקת הפרומפט ללוח">העתקת פרומפט</button>` : ""}
        <pre>${esc(j.prompt || "(בלי פרומפט)")}</pre>
        <pre>${esc(JSON.stringify(j.params, null, 1))}</pre>
        ${j.refs.length ? `<div class="refs">${j.refs.map((a) => `<div class="ref">${a.kind === "image" ? `<img class="thumb" src="${a.url}">` : `<div class="thumb">${a.kind}</div>`}<div class="name">${esc(a.name)}</div></div>`).join("")}</div>` : ""}
        <div class="actions">
          <button data-act="rerun" title="טעינה מחדש של הפרומפט, ההגדרות והרפרנסים לטופס">שימוש חוזר בהגדרות</button>
          <button data-act="vary">וריאציות</button>
          ${j.outputs.length ? `<button data-act="ref">שימוש כרפרנס</button>` : ""}
          ${isDraft(j) ? `<button data-act="final">Final 1080p (אותה לקיחה)</button>` : ""}
          ${video ? `<button data-act="upscale">שדרוג איכות (Topaz)</button>` : ""}
          ${j.outputs.map((o, i) => `<a class="btn" href="${o.url}" download data-dl="${j.id}:${i}">הורדה${j.outputs.length > 1 ? ` ${i + 1}` : ""}</a>`).join("")}
          ${ACTIVE.includes(j.status) ? "" : `<button data-act="star">${j.starred ? "★ הסרת הכוכב" : "☆ סימון בכוכב"}</button><button data-act="rename">שינוי שם</button>${j.outputs.length ? `<button data-act="path" title="מעתיק ללוח את שם הקובץ והנתיב המלא שלו בשרת">העתק שם וניתוב</button>` : ""}${video ? `<button data-act="split">פיצול</button><button data-act="join">חיבור עם קבצים נוספים</button>` : ""}${j.model === "join" && j.params.sources ? `<button data-act="editjoin">עריכת חיבור (סדר וקיצוץ)</button>` : ""}<button data-act="archive">${j.archived ? "שחזור מהארכיון" : "ארכיון"}</button><button data-act="delete">מחיקה</button>`}
          <button data-act="close">→ חזרה</button>
        </div>
        ${j.outputs.map((o) => `<div class="path">~/Studio/library/${esc(decodeURIComponent(o.url.replace("/library/", "")))}</div>`).join("")}
      </div>
    </div>`;
  dlg.querySelectorAll("[data-act]").forEach((b) => (b.onclick = () => detailAction(b.dataset.act, j).catch((e) => alert(e.message))));
  dlg.dataset.job = id;
  dlg.showModal();
  pushRoute(dlg);
}

// Click outside a dialog's content closes it; closing also stops any playing video.
for (const dlg of document.querySelectorAll("dialog")) {
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener("close", () => dlg.querySelectorAll("video").forEach((v) => v.pause()));
}

const isDraft = (j) => j.params.draft && j.status === "done";

async function detailAction(act, j) {
  const dlg = $("#detail");
  if (act === "close") return dlg.close();
  if (act === "star") { // stays in the file: only the button changes
    if (await starJob(j.id, !j.starred)) { j.starred = !j.starred; const b = dlg.querySelector('[data-act="star"]'); if (b) b.textContent = j.starred ? "★ הסרת הכוכב" : "☆ סימון בכוכב"; }
    return;
  }
  if (act === "rename") return renameJob(j.id);
  if (act === "path") return copyPath(j.id);
  if (act === "join") { quietClose(dlg); return openComposer({ preselect: j.id }); }
  if (act === "editjoin") { quietClose(dlg); return openComposer({ edit: j }); }
  if (act === "split") { quietClose(dlg); return openSplit(j.id); }
  if (act === "archive") { // stays in the file: only the button changes
    if (await archiveJob(j.id, !j.archived)) { j.archived = j.archived ? 0 : 1; const b = dlg.querySelector('[data-act="archive"]'); if (b) b.textContent = j.archived ? "שחזור מהארכיון" : "ארכיון"; }
    return;
  }
  if (act === "delete") return deleteJob(j.id);
  if (act === "final") {
    const est = await api("/api/estimate", { method: "POST", body: { draft_of: j.id } });
    if (!confirm(`לעבד את הלקיחה הזו ב-1080p מקורי תמורת ${usd(est.total)}?`)) return;
    await api("/api/jobs", { method: "POST", body: { draft_of: j.id, confirmedTotal: est.total } });
    dlg.close();
    switchTab("queue");
    return loadJobs();
  }
  if (act === "rerun" || act === "vary") {
    $("#prompt").value = j.prompt;
    offerBrief(j.brief);
    $("#shotList").checked = false;
    state.refs = j.refs;
    selectModel(j.model, act === "vary" ? { ...j.params, seed: null } : j.params);
    $("#count").value = act === "vary" ? 4 : 1;
    $("#varySeed").checked = true;
  } else if (act === "ref" || act === "upscale") {
    const outIndex = act === "upscale" ? j.outputs.findIndex((o) => o.kind === "video") : 0;
    const asset = await api("/api/assets/from-job", { method: "POST", body: { jobId: j.id, index: outIndex } });
    if (act === "upscale") {
      state.refs = [asset];
      selectModel("topaz-upscale");
    } else {
      state.refs.push(asset);
      renderRefs();
      refreshEstimate();
    }
  }
  dlg.close();
  $("#prompt").focus();
  $(".create").scrollTo({ top: 0, behavior: "smooth" });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// ---------------- @ mentions ----------------
// Typing @ in the prompt lists the attached references (with thumbnails); picking one inserts its label.

const mention = { open: false, start: 0, items: [], index: 0 };

function mentionCandidates(query) {
  const labels = refLabels();
  return state.refs
    .map((a, i) => ({ a, label: labels[i] }))
    .filter(({ a, label }) => !a.uploading && label.startsWith("@") && label.toLowerCase().replace(/\s/g, "").includes(query.toLowerCase().replace(/\s/g, "")));
}

function closeMention() {
  mention.open = false;
  $("#mention").hidden = true;
}

function renderMention() {
  const box = $("#mention");
  box.hidden = false;
  box.innerHTML = mention.items.length ? mention.items.map(({ a, label }, i) => `
    <div class="mention-item ${i === mention.index ? "on" : ""}" data-i="${i}">
      ${a.kind === "image" ? `<img src="${a.url}">` : a.kind === "video" ? videoThumb(a.url) : `<span class="audio">♪</span>`}
      <b>${esc(label)}</b><span class="name">${esc(a.name)}</span>
    </div>`).join("")
    : `<div class="mention-empty">${state.refs.length ? "התמונות האלה הן פריימי התחלה / סיום — אין צורך בתווית @." : "עדיין אין רפרנסים — הוסיפי אחד למטה, ואז הקלידי @."}</div>`;
  box.querySelectorAll(".mention-item").forEach((el) => (el.onmousedown = (e) => { e.preventDefault(); pickMention(Number(el.dataset.i)); }));
}

function updateMention() {
  const t = $("#prompt");
  const before = t.value.slice(0, t.selectionStart);
  const m = before.match(/@([A-Za-z]*\s?\d*)$/);
  if (!m) return closeMention();
  if (!mention.open) mention.index = 0; // each new @ starts on the first reference
  mention.open = true;
  mention.start = before.length - m[0].length;
  mention.items = mentionCandidates(m[1]);
  mention.index = Math.min(mention.index, Math.max(0, mention.items.length - 1));
  renderMention();
}

function pickMention(i) {
  const item = mention.items[i];
  if (!item) return closeMention();
  const t = $("#prompt");
  const end = t.selectionStart;
  const insert = `${item.label} `;
  t.value = t.value.slice(0, mention.start) + insert + t.value.slice(end);
  t.selectionStart = t.selectionEnd = mention.start + insert.length;
  closeMention();
  t.focus();
  refreshEstimate();
}

$("#prompt").addEventListener("input", updateMention);
$("#prompt").addEventListener("input", () => state.model?.kind === "audio" && refreshEstimate()); // speech is priced by text length
$("#prompt").addEventListener("click", updateMention);
$("#prompt").addEventListener("blur", () => setTimeout(closeMention, 150));
$("#prompt").addEventListener("keydown", (e) => {
  if (!mention.open) return;
  if (e.key === "Escape") return e.preventDefault(), closeMention();
  if (!mention.items.length) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const n = mention.items.length;
    mention.index = (mention.index + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
    renderMention();
  } else if (e.key === "Enter" || e.key === "Tab") {
    e.preventDefault();
    pickMention(mention.index);
  }
});

// ---------------- prompt assistant ----------------

let beforeAssist = null;
// The owner's own text behind the English prompt now in the box. Saved with each generation so that
// "Back to my text" still works when the image is reopened later.
function offerBrief(brief) {
  assistBrief = brief || null;
  beforeAssist = assistBrief;
  $("#assistUndo").hidden = !assistBrief;
  $("#assistUndo").textContent = "↩ Back to my text";
  $("#assistNote").textContent = "";
}
$("#assistBtn").onclick = async () => {
  const text = $("#prompt").value.trim();
  if (!text) return showError("קודם כתבי מה שאת רוצה (עברית בסדר)");
  const btn = $("#assistBtn");
  btn.disabled = true;
  btn.textContent = "✨ Writing…";
  showError("");
  try {
    const r = await api("/api/assist", {
      method: "POST",
      body: { model: state.model.id, params: state.values, refs: state.refs.filter((a) => !a.uploading).map((a) => a.id), text },
    });
    beforeAssist = text;
    assistBrief = text;
    $("#prompt").value = r.prompt;
    $("#shotList").checked = false;
    $("#assistUndo").hidden = false;
    $("#assistUndo").textContent = "↩ Back to my text";
    $("#assistNote").textContent = `נכתב עבור ${state.model.label.split(" · ")[0]} · ${usd(r.cost)}`;
    renderBudget(r.budget);
    refreshEstimate();
  } catch (e) {
    showError(e.message);
  }
  btn.disabled = false;
  btn.textContent = "✨ Write English prompt";
};
// Clearing keeps the text one click away, so an accidental clear is not a loss.
$("#clearPrompt").onclick = () => {
  const text = $("#prompt").value;
  if (!text) return;
  beforeAssist = text;
  assistBrief = null;
  $("#prompt").value = "";
  $("#assistUndo").hidden = false;
  $("#assistUndo").textContent = "↩ Restore text";
  $("#assistNote").textContent = "";
  $("#prompt").focus();
  refreshEstimate();
};

$("#assistUndo").onclick = () => {
  if (beforeAssist != null) $("#prompt").value = beforeAssist;
  assistBrief = null;
  $("#assistUndo").hidden = true;
  $("#assistUndo").textContent = "↩ Back to my text";
  $("#assistNote").textContent = "";
  refreshEstimate();
};

// ---------------- saved references ----------------

async function openSaved() {
  const { assets } = await api("/api/assets");
  const dlg = $("#saved");
  const picked = () => new Set(state.refs.map((a) => a.id));
  const render = () => {
    const on = picked();
    dlg.innerHTML = `
      <button class="close-x" id="savedClose" aria-label="Close">×</button>
      <div class="body">
        <h2>Saved references</h2>
        <p>Everything you've uploaded stays here. Click to add or remove from this generation.</p>
        <div class="saved-grid">${assets.length ? assets.map((a) => `
          <div class="saved-item ${on.has(a.id) ? "on" : ""}" data-id="${a.id}" title="${esc(a.name)}">
            ${a.kind === "image" ? `<img src="${a.url}" loading="lazy">`
              : a.kind === "video" ? videoThumb(a.url)
              : `<div class="audio">♪</div>`}
            <span class="tag">${a.kind}${a.duration ? ` · ${a.duration.toFixed(0)}s` : ""}</span>
            <button class="x" data-hide="${a.id}" title="Remove from saved">×</button>
            <div class="name">${esc(a.name)}</div>
          </div>`).join("") : `<div class="empty">Nothing saved yet — upload a reference once and it appears here.</div>`}</div>
        <div class="actions"><button class="ghost" id="savedDone">Done</button></div>
      </div>`;
    $("#savedClose").onclick = $("#savedDone").onclick = () => dlg.close();
    dlg.querySelectorAll(".saved-item").forEach((el) => (el.onclick = async (e) => {
      const id = el.dataset.id;
      if (e.target.dataset.hide) {
        if (!confirm("להסיר את הרפרנס הזה מהרשימה השמורה? (הקובץ עצמו נשמר.)")) return;
        await api(`/api/assets/${id}/hide`, { method: "POST" });
        assets.splice(assets.findIndex((a) => a.id === id), 1);
      } else if (on.has(id)) {
        state.refs = state.refs.filter((a) => a.id !== id);
      } else {
        state.refs.push(assets.find((a) => a.id === id));
      }
      renderRefs();
      refreshEstimate();
      render();
    }));
  };
  render();
  if (!dlg.open) dlg.showModal();
}
$("#savedBtn").onclick = () => openSaved().catch((e) => showError(e.message));

// ---------------- other devices ----------------

async function openRemote(update) {
  const r = update ? await api("/api/remote", { method: "POST", body: update }) : await api("/api/remote");
  const dlg = $("#remote");
  dlg.innerHTML = `
    <div class="body">
      <h2>Use Shai Studio on other devices</h2>
      <p>Turn this on, then open one of the links below on your other computer or phone. The link contains a private
        access code — don't share it. This Mac must be on and running Shai Studio.</p>
      <label class="switch"><input type="checkbox" id="remoteOn" ${r.enabled ? "checked" : ""}> Allow access from my other devices</label>
      ${r.enabled ? (r.links.length ? r.links.map((l) => `
        <div class="link-row"><span class="lbl">${esc(l.label)}</span><code>${esc(l.url)}</code>
          <button class="ghost copy" data-url="${esc(l.url)}">Copy</button></div>`).join("")
        : `<p>No network found — connect this Mac to Wi-Fi.</p>`) : ""}
      <p>Away from home? Install <b>Tailscale</b> (free) on this Mac and the other device, sign in with the same account,
        and a "Tailscale — works anywhere" link appears here.</p>
      <div class="actions">
        ${r.enabled ? `<button class="ghost" id="rotate" title="Old links stop working">New link (revoke old)</button>` : ""}
        <button class="ghost" id="remoteClose">Close</button>
      </div>
    </div>`;
  $("#remoteOn").onchange = (e) => openRemote({ enabled: e.target.checked }).catch((err) => alert(err.message));
  $("#remoteClose").onclick = () => dlg.close();
  if ($("#rotate")) $("#rotate").onclick = () => confirm("ליצור קישור חדש? מכשירים שמשתמשים בישן יצטרכו את החדש.") && openRemote({ rotate: true });
  dlg.querySelectorAll(".copy").forEach((b) => (b.onclick = async () => {
    await navigator.clipboard.writeText(b.dataset.url);
    b.textContent = "הועתק ✓";
  }));
  if (!dlg.open) dlg.showModal();
}
$("#remoteBtn").onclick = () => openRemote().catch((e) => alert(e.message));

// ---------------- keys ----------------

const KEY_FIELDS = [
  ["FAL_KEY", "fal", "fal.ai", "https://fal.ai/dashboard/keys", "Images, MiniMax, Kling, upscaling, the prompt assistant and hosting of reference files. Needed for almost everything."],
  ["EVOLINK_API_KEY", "evolink", "EvoLink", "https://evolink.ai", "Optional. Seedance with people in the references, and MAGI-2."],
  ["ARK_API_KEY", "modelark", "BytePlus ModelArk", "https://console.byteplus.com/ark", "Optional. Seedance direct — the cheapest route."],
  ["BFL_API_KEY", "bfl", "Black Forest Labs (FLUX)", "https://dashboard.bfl.ai", "Optional. FLUX 3.1 Video straight from BFL. Create the key in the BFL dashboard → API Keys."],
  ["GEMINI_API_KEY", "gemini", "Google Gemini API", "https://aistudio.google.com/apikey", "Optional. Nano Banana 3 straight from Google. The key's project needs billing turned on (no free tier)."],
  ["DASHSCOPE_API_KEY", "dashscope", "Alibaba Model Studio key", "https://modelstudio.console.alibabacloud.com", "Optional. HappyWan straight from Alibaba. Create the key in Model Studio → API Key."],
  ["DASHSCOPE_BASE_URL", "dashscope_url", "Alibaba workspace URL", "https://modelstudio.console.alibabacloud.com", "Goes with the Alibaba key, e.g. https://ws-xxxx.us-east-1.maas.aliyuncs.com. A US, Frankfurt, Tokyo or Hong Kong workspace is about 17% cheaper than Singapore."],
];
function openKeys(firstRun = false) {
  const dlg = $("#keysDlg");
  dlg.innerHTML = `
    <div class="body">
      <h2>${firstRun ? "ברוכה הבאה — הוסיפי את מפתחות ה-API" : "מפתחות ה-API שלך"}</h2>
      <p>Shai Studio עובד עם החשבונות שלך אצל ספקי ה-AI: את משלמת להם ישירות ורואה את המחיר לפני כל הרצה. יוצרים מפתח באתר הספק, מדביקים כאן ולוחצים שמירה. המפתחות נשמרים רק במחשב הזה
        (${esc(state.envFile)}) ולא מוצגים שוב.</p>
      ${KEY_FIELDS.map(([name, id, label, url, help]) => `
        <label class="field">
          <span>${label} ${state.keys[id] ? `<b style="color:var(--good)">✓ נשמר</b>` : `<b style="color:var(--warn)">לא הוגדר</b>`}
            · <a href="${url}" target="_blank" rel="noopener">קבלת מפתח</a></span>
          <input type="${name.endsWith("_URL") ? "text" : "password"}" data-key="${name}" autocomplete="off" spellcheck="false" placeholder="${state.keys[id] ? "השאירי ריק כדי לשמור את המפתח הקיים" : "הדביקי כאן את המפתח"}">
          <small class="note" style="margin:4px 0 0">${help}</small>
        </label>`).join("")}
      <p id="keysError" class="error" hidden></p>
      <div class="actions">
        <button class="ghost" id="keysClose">→ חזרה</button>
        <button class="primary" id="keysSave">שמירה</button>
      </div>
    </div>`;
  $("#keysClose").onclick = () => dlg.close();
  $("#keysSave").onclick = async () => {
    const body = {};
    for (const input of dlg.querySelectorAll("input[data-key]")) if (input.value.trim()) body[input.dataset.key] = input.value.trim();
    try {
      if (Object.keys(body).length) {
        state.keys = (await api("/api/keys", { method: "POST", body })).keys;
        loadBalances(true);
      }
      dlg.close();
    } catch (e) {
      $("#keysError").textContent = e.message;
      $("#keysError").hidden = false;
    }
  };
  if (!dlg.open) { dlg.showModal(); pushRoute(dlg); }
}
$("#keysBtn").onclick = () => openKeys();

// Backup chip: when the library was last copied to the cloud folder. Click (on the Mac itself) to back up now.
function renderBackup(b) {
  const btn = $("#backupBtn");
  if (!b) return;
  btn.hidden = false;
  if (!b.dir) {
    btn.textContent = "גיבוי כבוי";
    btn.title = "No Google Drive folder was found on this Mac. Install Google Drive for desktop, or set STUDIO_BACKUP.";
    btn.onclick = () => alert(btn.title);
    return;
  }
  const days = b.lastAt ? Math.floor((Date.now() - Date.parse(b.lastAt)) / 86_400_000) : null;
  btn.textContent = b.error ? "הגיבוי נכשל" : days == null ? "גיבוי: מעולם לא" : days === 0 ? "גובה היום" : `גובה לפני ${days} ימים`;
  btn.style.color = b.error || days == null || days > 2 ? "var(--warn)" : "";
  btn.title = `${b.error ? `Last error: ${b.error}\n` : ""}Daily copy to ${b.dir}${b.lastAt ? `\nLast: ${new Date(b.lastAt).toLocaleString()}` : ""}\nClick to back up now.`;
  btn.onclick = async () => {
    btn.textContent = "מגבה…";
    btn.disabled = true;
    try { renderBackup(await api("/api/backup", { method: "POST" })); }
    catch (e) { alert(e.message); renderBackup({ ...b, error: e.message }); }
    finally { btn.disabled = false; }
  };
}

// A split that was started from the composer returns there, with the new parts in the timeline. The composer must be
// opened once, with the parts: the address router would otherwise open it a second time from the old saved order.
// Registered before leaveRoute, so that going back happens here and the composer opens only after it.
let composerReturning = false;
$("#split").addEventListener("close", () => {
  const back = splitReturn; splitReturn = null;
  if (!back) return;
  const dlg = $("#split");
  const goBack = location.hash === dlgHash(dlg) && history.state?.app; // closed from inside the split screen
  dlg.dataset.quiet = "1";
  composerReturning = true;
  const open = () => openComposer({ edit: back.edit, splits: back.splits, project: back.project }).catch((e) => alert(e.message)).finally(() => (composerReturning = false));
  if (goBack) { addEventListener("popstate", open, { once: true }); history.back(); } else setTimeout(open, 0);
});
for (const dlg of ROUTED) dlg.addEventListener("close", () => leaveRoute(dlg));
// ---------------- boot ----------------

async function boot() {
  const s = await api("/api/state");
  state.models = s.models;
  $("#mockBadge").hidden = !s.mock;
  state.keys = s.keys;
  state.envFile = s.envFile;
  renderBalances([]);
  loadBalances();
  renderBackup(s.backup);
  if (!s.mock && !Object.values(s.keys).some(Boolean)) openKeys(true);
  setInterval(loadBalances, 90_000);
  loadLabels();
  for (const m of s.models) $("#filterModel").add(new Option(heLabel(m.label), m.id));
  renderKindTabs();
  renderBudget(s.budget);
  // The "Other devices" panel is only available on this Mac itself.
  api("/api/remote").then(() => ($("#remoteBtn").hidden = false)).catch(() => {});
  let last = null;
  try { last = localStorage.getItem("studio.model"); } catch {}
  selectModel(last || s.models[0].id);
  await route();
  await loadJobs();
  const loop = async () => {
    await loadJobs();
    setTimeout(loop, state.jobs.some((j) => ACTIVE.includes(j.status)) ? 2000 : 8000);
  };
  setTimeout(loop, 2000);
}
boot();
