import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { ASSIST_MAX_USD, assistPrompt } from "./assist.ts";
import { backupState, runBackup, startBackups } from "./backup.ts";
import { budgetState, spendReport } from "./budget.ts";
import { config, paths, saveSecrets } from "./config.ts";
import { db, getAsset, getJob, getSetting, monthKey, now, setSetting, type AssetRow, type JobRow } from "./db.ts";
import { cancelJob, createJobs, planJobs, startWorker } from "./jobs.ts";
import { libraryPath, registerAsset } from "./library.ts";
import { kindOf, mimeFor } from "./media.ts";
import { MODELS, PRICES_VERIFIED } from "./models.ts";
import { joinOutputs, previewTransition } from "./join.ts";
import { createProject, deleteProject, duplicateProject, getProject, listProjects, markJoined, publicProject, updateProject } from "./projects.ts";
import { addLabels, allLabels, cleanStoredNames, cleanText, parseLabels, removeLabel } from "./labels.ts";
import { spawnSync } from "node:child_process";
import { findFfprobe, shiftSplit, splitOutput } from "./split.ts";
import { getTask, startTask } from "./tasks.ts";
import { balances, checkFal, keyStatus } from "./providers.ts";

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, params: string[], url: URL) => Promise<unknown> | unknown;
const routes: { method: string; pattern: RegExp; handler: Handler }[] = [];
const route = (method: string, pattern: RegExp, handler: Handler) => routes.push({ method, pattern, handler });

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJsonBody(req: http.IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

const STATIC_TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };

function sendFile(res: http.ServerResponse, file: string, req: http.IncomingMessage) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, "Not found");
  const size = fs.statSync(file).size;
  const type = STATIC_TYPES[path.extname(file)] ?? mimeFor(file);
  // Range support so <video> can seek.
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Number(range[2]) : size - 1;
    res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1 });
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes", "Cache-Control": "no-cache" });
  fs.createReadStream(file).pipe(res);
}

const publicAsset = (a: AssetRow) => ({
  id: a.id, kind: a.kind, name: a.name, mime: a.mime, bytes: a.bytes, width: a.width, height: a.height, duration: a.duration,
  url: `/assets/${a.id}`,
});

const publicJob = (j: JobRow) => ({
  ...j,
  labels: parseLabels(j.labels),
  params: JSON.parse(j.params),
  refs: (JSON.parse(j.refs) as string[]).map((id) => getAsset(id)).filter(Boolean).map((a) => publicAsset(a!)),
  outputs: (JSON.parse(j.outputs ?? "[]") as { path: string; kind: string }[]).map((o) => ({ ...o, url: `/library/${o.path.split(path.sep).map(encodeURIComponent).join("/")}${j.model === "join" && j.finished_at ? `?v=${Date.parse(j.finished_at)}` : ""}` })),
  provider_meta: undefined,
});

// ---------------- API ----------------

route("GET", /^\/api\/state$/, () => ({
  models: MODELS.map(({ id, label, group, kind, provider, refs, params, note, frames, noPrompt }) => ({ id, label, group, kind, provider, refs, params, note, frames, noPrompt })),
  keys: keyStatus(),
  mock: config.mock,
  budget: budgetState(),
  pricesVerified: PRICES_VERIFIED,
  libraryDir: paths.library,
  envFile: paths.env,
  assistMaxUsd: ASSIST_MAX_USD,
  backup: backupState(),
}));

route("POST", /^\/api\/backup$/, async (req) => {
  if (!isLocal(req)) throw new HttpError(403, "Local only");
  await runBackup();
  return backupState();
});

route("POST", /^\/api\/settings$/, async (req) => {
  const body = await readJsonBody(req);
  if (body.monthly_cap_usd !== undefined) {
    const cap = Number(body.monthly_cap_usd);
    if (!Number.isFinite(cap) || cap < 0) throw new HttpError(400, "Cap must be a positive number");
    setSetting("monthly_cap_usd", String(cap));
  }
  return budgetState();
});

// Keys screen: the owner pastes provider keys in the browser instead of editing ~/Studio/.env by hand.
route("POST", /^\/api\/keys$/, async (req) => {
  if (!isLocal(req)) throw new HttpError(403, "Keys can only be changed on the computer running Shai Studio");
  saveSecrets(await readJsonBody(req));
  return { keys: keyStatus() };
});

route("GET", /^\/api\/balances$/, async (_req, _res, _p, url) => ({ balances: await balances(url.searchParams.get("fresh") === "1") }));

route("GET", /^\/api\/check$/, async () => ({ fal: await checkFal() }));

route("GET", /^\/api\/spend$/, () => ({ ...budgetState(), ...spendReport() }));

route("POST", /^\/api\/assets$/, async (req) => {
  const name = decodeURIComponent(String(req.headers["x-filename"] || "upload"));
  const tmp = path.join(paths.uploads, `.tmp-${crypto.randomUUID()}`);
  await pipeline(req, fs.createWriteStream(tmp));
  return publicAsset(registerAsset(tmp, name, String(req.headers["content-type"] || "")));
});

// Import: a file from the user's computer becomes a normal library file (its own job), so it can be played, split,
// joined, renamed, archived or deleted like generated files. Costs nothing and is not sent to any provider.
route("POST", /^\/api\/import$/, async (req) => {
  const original = decodeURIComponent(String(req.headers["x-filename"] || "file"));
  const ext = path.extname(original);
  const mime = mimeFor(original, String(req.headers["content-type"] || ""));
  const kind = kindOf(mime);
  if (!kind) throw new HttpError(400, `סוג קובץ לא נתמך: ${original}`);
  const stem = path.basename(original, ext).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().slice(0, 80) || "file";
  const month = monthKey();
  const dir = path.join(paths.library, month);
  fs.mkdirSync(dir, { recursive: true });
  let target = path.join(dir, `${stem}${ext}`);
  for (let n = 2; fs.existsSync(target); n++) target = path.join(dir, `${stem}_${n}${ext}`);
  const tmp = `${target}.part`;
  try {
    await pipeline(req, fs.createWriteStream(tmp));
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  const id = crypto.randomUUID();
  const t0 = now();
  db.prepare(
    `INSERT INTO jobs (id, model, prompt, params, refs, status, provider, cost_estimate, cost_actual, outputs, created_at, finished_at, month, title)
     VALUES (?, 'import', ?, '{}', '[]', 'done', 'local', 0, 0, ?, ?, ?, ?, ?)`,
  ).run(id, `יובא מהמחשב: ${original}`, JSON.stringify([{ path: path.relative(paths.library, target), kind }]), t0, t0, month, path.basename(original, ext));
  return publicJob(getJob(id)!);
});

// Reference library: everything uploaded before, newest / most recently used first.
route("GET", /^\/api\/assets$/, (_req, _res, _p, url) => {
  const kind = url.searchParams.get("kind");
  const rows = db
    .prepare(`SELECT * FROM assets WHERE hidden = 0 ${kind ? "AND kind = ?" : ""} ORDER BY COALESCE(last_used_at, created_at) DESC LIMIT 300`)
    .all(...(kind ? [kind] : [])) as AssetRow[];
  return { assets: rows.filter((a) => fs.existsSync(a.path)).map(publicAsset) };
});

// Removes a reference from the library view only; the file and past jobs are untouched.
route("POST", /^\/api\/assets\/([\w-]+)\/hide$/, (_req, _res, [id]) => {
  db.prepare("UPDATE assets SET hidden = 1 WHERE id = ?").run(id);
  return { ok: true };
});

route("POST", /^\/api\/assets\/from-job$/, async (req) => {
  const { jobId, index = 0 } = await readJsonBody(req);
  const job = getJob(jobId);
  const out = job && (JSON.parse(job.outputs ?? "[]") as { path: string }[])[index];
  if (!out) throw new HttpError(404, "No such output");
  const file = libraryPath(out.path);
  return publicAsset(registerAsset(file, path.basename(file), mimeFor(file), true));
});

// Local file path → reference asset (used by the MCP server). The file is copied, never moved.
route("POST", /^\/api\/assets\/from-path$/, async (req) => {
  if (!isLocal(req)) throw new HttpError(403, "Local only");
  const { path: src } = await readJsonBody(req);
  if (typeof src !== "string" || !path.isAbsolute(src) || !fs.existsSync(src) || !fs.statSync(src).isFile()) {
    throw new HttpError(400, "path must be an absolute path to an existing file");
  }
  const tmp = path.join(paths.uploads, `.tmp-${crypto.randomUUID()}`);
  fs.copyFileSync(src, tmp);
  return publicAsset(registerAsset(tmp, path.basename(src), mimeFor(src)));
});

route("GET", /^\/assets\/([\w-]+)$/, (req, res, [id]) => {
  const a = getAsset(id);
  if (!a) throw new HttpError(404, "Not found");
  sendFile(res, a.path, req);
});

route("POST", /^\/api\/estimate$/, async (req) => {
  const body = await readJsonBody(req);
  const plan = planJobs(body);
  return { perJob: plan.estimate, jobs: plan.jobs.length, total: plan.total, params: plan.params, budget: budgetState() };
});

// Prompt assistant (a small paid LLM call; the UI button states the cost).
route("POST", /^\/api\/assist$/, async (req) => ({ ...(await assistPrompt(await readJsonBody(req))), budget: budgetState() }));

route("POST", /^\/api\/jobs$/, async (req) => {
  const body = await readJsonBody(req);
  return { jobs: createJobs(body).map(publicJob), budget: budgetState() };
});

route("GET", /^\/api\/jobs$/, (_req, _res, _p, url) => {
  const starredOnly = url.searchParams.get("starred") === "1"; // the compose tab: every starred file, in the order set there
  const where: string[] = ["model != 'prompt-assistant'", "deleted = 0", starredOnly ? "starred = 1" : url.searchParams.get("archived") === "1" ? "archived = 1" : "archived = 0"]; // assistant calls count toward spend but aren't generations
  const args: (string | number)[] = [];
  const status = url.searchParams.get("status");
  if (status === "active") where.push("status IN ('queued','submitting','running','downloading')");
  else if (status) (where.push("status = ?"), args.push(status));
  const model = url.searchParams.get("model");
  if (model) (where.push("model = ?"), args.push(model));
  const q = url.searchParams.get("q");
  if (q) (where.push("(prompt LIKE ? OR title LIKE ? OR (json_valid(jobs.labels) AND EXISTS (SELECT 1 FROM json_each(jobs.labels) WHERE value LIKE ?)))"), args.push(`%${q}%`, `%${q}%`, `%${q}%`));
  const label = url.searchParams.get("label");
  if (url.searchParams.get("nolabel") === "1") where.push("(jobs.labels IS NULL OR NOT json_valid(jobs.labels) OR json_array_length(jobs.labels) = 0)");
  else if (label) (where.push("(json_valid(jobs.labels) AND EXISTS (SELECT 1 FROM json_each(jobs.labels) WHERE value = ?))"), args.push(label));
  const limit = Math.min(Number(url.searchParams.get("limit") || 60), 500);
  const rows = db
    .prepare(`SELECT * FROM jobs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${starredOnly ? "star_order ASC, created_at ASC" : "created_at DESC"} LIMIT ?`)
    .all(...args, limit) as JobRow[];
  return { jobs: rows.map(publicJob), budget: budgetState() };
});

route("GET", /^\/api\/jobs\/([\w-]+)$/, (_req, _res, [id]) => {
  const j = getJob(id);
  if (!j) throw new HttpError(404, "Not found");
  return publicJob(j);
});

const ACTIVE_STATUSES = ["queued", "submitting", "running", "downloading"];

// Archive hides a job (and its files) from the queue and library; it can be restored from the archive tab.
route("POST", /^\/api\/jobs\/([\w-]+)\/archive$/, async (req, _res, [id]) => {
  const j = getJob(id);
  if (!j) throw new HttpError(404, "Not found");
  if (ACTIVE_STATUSES.includes(j.status)) throw new HttpError(400, "המשימה עדיין רצה — אפשר לארכב אחרי שתסתיים");
  const body = (await readJsonBody(req)) as { archived?: boolean };
  db.prepare("UPDATE jobs SET archived = ? WHERE id = ?").run(body.archived === false ? 0 : 1, id);
  return { ok: true };
});

// Split: cuts a video/audio output in two at a given second, saved as a new job (the original stays).
route("POST", /^\/api\/split$/, async (req) => {
  const { jobId, index = 0, at } = (await readJsonBody(req)) as { jobId: string; index?: number; at: number };
  try {
    return { task: startTask(`split:${jobId}:${index}`, String(at), async (progress) => ({ jobs: (await splitOutput(jobId, Number(index), Number(at), progress)).map(publicJob) })) };
  } catch (e: any) {
    throw new HttpError(409, e.message); // another action is already running on this file
  }
});

// The composer's arrangement (which files are in the timeline, their order, trims, name) lives here so it survives reloads and other browsers.
const draftKey = (edit: unknown) => `composerDraft:${typeof edit === "string" && edit ? edit : "new"}`;
route("GET", /^\/api\/composer-draft$/, (_req, _res, _p, url) => {
  const raw = getSetting(draftKey(url.searchParams.get("edit")));
  return { draft: raw ? JSON.parse(raw) : null };
});
route("POST", /^\/api\/composer-draft$/, async (req) => {
  const { edit, draft } = (await readJsonBody(req)) as { edit?: string | null; draft?: unknown };
  setSetting(draftKey(edit), JSON.stringify(draft ?? null));
  return { ok: true };
});

// Star / unstar a file. Starred files feed the compose tab; a newly starred file goes to the end of the order.
route("POST", /^\/api\/jobs\/([\w-]+)\/star$/, async (req, _res, [id]) => {
  if (!getJob(id)) throw new HttpError(404, "Not found");
  const { starred } = (await readJsonBody(req)) as { starred?: boolean };
  if (starred === false) db.prepare("UPDATE jobs SET starred = 0 WHERE id = ?").run(id);
  else db.prepare("UPDATE jobs SET starred = 1, star_order = (SELECT COALESCE(MAX(star_order), 0) + 1 FROM jobs) WHERE id = ? AND starred = 0").run(id);
  return { ok: true };
});

// Saves the order of starred files: the given ids take over the same set of positions in the new sequence.
route("POST", /^\/api\/stars\/order$/, async (req) => {
  const { ids } = (await readJsonBody(req)) as { ids: string[] };
  if (!Array.isArray(ids) || !ids.length) throw new HttpError(400, "אין קבצים לסידור");
  const marks = ids.map(() => "?").join(",");
  const slots = (db.prepare(`SELECT star_order FROM jobs WHERE starred = 1 AND id IN (${marks}) ORDER BY star_order`).all(...ids) as { star_order: number }[]).map((r) => r.star_order);
  if (slots.length !== ids.length) throw new HttpError(400, "חלק מהקבצים כבר לא מסומנים בכוכב");
  const set = db.prepare("UPDATE jobs SET star_order = ? WHERE id = ?");
  ids.forEach((id, i) => set.run(slots[i], id));
  return { ok: true };
});

// Move the cut by one frame between the two parts of a split (re-cuts both from the original).
route("POST", /^\/api\/split\/shift$/, async (req) => {
  const { id, direction } = (await readJsonBody(req)) as { id: string; direction: number };
  try {
    return { task: startTask(`shift:${id}`, String(direction), async (progress) => ({ jobs: (await shiftSplit(id, Number(direction), progress)).map(publicJob) })) };
  } catch (e: any) {
    throw new HttpError(409, e.message); // another action is already running on this file
  }
});

// Splitting runs in the background (a long file takes minutes); the page asks here how far it got.
route("GET", /^\/api\/tasks\/([\w-]+)$/, (_req, _res, [id]) => {
  const task = getTask(id);
  if (!task) throw new HttpError(404, "הפעולה לא נמצאה (ייתכן שהשרת הופעל מחדש). בדקי בספרייה אם הקבצים נוצרו");
  return task;
});

// Join: appends finished video outputs one after another (hard cut or transition) into a new file.
route("POST", /^\/api\/join$/, async (req) => {
  const { items, title, replaceId, projectId } = (await readJsonBody(req)) as { items: { jobId: string; index: number; trimStart?: number; trimEnd?: number }[]; title?: string; replaceId?: string; projectId?: string };
  try {
    const joined = await joinOutputs(Array.isArray(items) ? items : [], title, replaceId);
    try { if (projectId && getProject(projectId)) markJoined(projectId, joined.id); } catch { /* bookkeeping only: the file exists, so the join must not look failed */ } // the project stays, marked as joined
    return publicJob(joined);
  } catch (e: any) {
    throw new HttpError(400, e.message);
  }
});

// A short sample of one transition, played in the composer before joining the whole film.
route("POST", /^\/api\/join\/preview$/, async (req, res) => {
  const { items, at } = (await readJsonBody(req)) as { items: { jobId: string; index: number }[]; at: number };
  const video = await previewTransition(Array.isArray(items) ? items : [], at);
  res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": video.length });
  res.end(video);
});

// Full on-disk path of a job's file(s), for pasting into other programs on this server. Nothing is copied or moved.
route("GET", /^\/api\/jobs\/([\w-]+)\/path$/, (_req, _res, [id]) => {
  const j = getJob(id);
  if (!j) throw new HttpError(404, "Not found");
  const outputs = JSON.parse(j.outputs ?? "[]") as { path: string }[];
  if (!outputs.length) throw new HttpError(400, "אין קובץ");
  return { paths: outputs.map((o) => libraryPath(o.path)) };
});

// Frame rate of one output (for stepping frame by frame in the split window). Falls back to 30.
route("POST", /^\/api\/probe$/, async (req) => {
  const { jobId, index = 0 } = (await readJsonBody(req)) as { jobId: string; index?: number };
  const job = getJob(jobId);
  const out = job && (JSON.parse(job.outputs ?? "[]") as { path: string }[])[Number(index)];
  const bin = findFfprobe();
  if (!out || !bin) return { fps: 30, duration: 0 };
  const file = libraryPath(out.path);
  const r = spawnSync(bin, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate", "-of", "csv=p=0", file], { encoding: "utf8" });
  const [a, b] = String(r.stdout).trim().split("/").map(Number);
  const fps = b ? a / b : a;
  const d = spawnSync(bin, ["-v", "error", "-show_entries", "format=duration,size", "-of", "json", file], { encoding: "utf8" });
  let fmt: any = {};
  try { fmt = JSON.parse(d.stdout).format ?? {}; } catch { /* unreadable: fall back to zeros */ }
  return { fps: fps > 1 && fps <= 240 ? fps : 30, duration: Number(fmt.duration) || 0, bytes: Number(fmt.size) || 0 };
});

// Rename sets a display name for the file (the prompt stays untouched). An empty name goes back to showing the prompt.
route("POST", /^\/api\/jobs\/([\w-]+)\/rename$/, async (req, _res, [id]) => {
  const j = getJob(id);
  if (!j) throw new HttpError(404, "Not found");
  const body = (await readJsonBody(req)) as { title?: string; cascade?: boolean };
  const title = [...cleanText(body.title)].slice(0, 200).join("");
  // The name the split parts were built from: the title, else the file's own name.
  const baseName = (job: JobRow, index = 0) => {
    const o = (JSON.parse(job.outputs ?? "[]") as { path: string }[])[index];
    return job.title || (o ? path.basename(o.path, path.extname(o.path)) : "");
  };
  const oldName = baseName(j);
  db.prepare("UPDATE jobs SET title = ? WHERE id = ?").run(title || null, id);
  // cascade: every split part made from this file (and parts made from those parts) gets the new name as its prefix.
  if (body.cascade) {
    const newName = title || baseName({ ...j, title: null } as JobRow);
    const walk = (parentId: string, from: string, to: string) => {
      const kids = db.prepare("SELECT * FROM jobs WHERE model = 'split' AND json_extract(params, '$.source') = ?").all(parentId) as JobRow[];
      for (const c of kids) {
        if (!c.title?.startsWith(`${from} · split `)) continue; // renamed on its own earlier: leave it alone
        const renamed = to + c.title.slice(from.length);
        db.prepare("UPDATE jobs SET title = ? WHERE id = ?").run(renamed, c.id);
        walk(c.id, c.title, renamed);
      }
    };
    walk(id, oldName, newName);
  }
  return { ok: true };
});

// Projects: named, saved arrangements of the composer. They keep references to library files, and stay after a join.
route("GET", /^\/api\/projects$/, () => ({ projects: listProjects() }));
route("POST", /^\/api\/projects$/, async (req) => {
  const body = (await readJsonBody(req)) as { name?: unknown; seq?: unknown; fileName?: unknown; label?: unknown; from?: unknown };
  if (typeof body.from === "string") { // duplicate
    const d = duplicateProject(body.from);
    if (!d) throw new HttpError(404, "Not found");
    return publicProject(d, true);
  }
  return publicProject(createProject(body), true);
});
route("GET", /^\/api\/projects\/([\w-]+)$/, (_req, _res, [id]) => {
  const r = getProject(id);
  if (!r) throw new HttpError(404, "Not found");
  return publicProject(r, true);
});
route("PUT", /^\/api\/projects\/([\w-]+)$/, async (req, _res, [id]) => {
  const r = updateProject(id, (await readJsonBody(req)) as { name?: unknown; seq?: unknown; fileName?: unknown });
  if (!r) throw new HttpError(404, "Not found");
  return publicProject(r);
});
route("DELETE", /^\/api\/projects\/([\w-]+)$/, (_req, _res, [id]) => {
  if (!deleteProject(id)) throw new HttpError(404, "Not found"); // the joined file, if any, is not touched
  return { ok: true };
});

// Labels: tags on files (not names). Adding keeps the existing ones; removing drops one label from the given files.
const idList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 1000) : []);
route("POST", /^\/api\/jobs\/labels$/, async (req) => {
  const body = (await readJsonBody(req)) as { ids?: unknown; add?: unknown };
  const add = Array.isArray(body.add) ? body.add : [body.add];
  return { changed: addLabels(idList(body.ids), add) };
});
route("POST", /^\/api\/jobs\/labels\/remove$/, async (req) => {
  const body = (await readJsonBody(req)) as { ids?: unknown; label?: unknown };
  return { changed: removeLabel(idList(body.ids), body.label) };
});
route("GET", /^\/api\/labels$/, () => ({ labels: allLabels() }));

// Delete removes the output files from the library. The job row stays (hidden) so monthly spend stays accurate.
route("POST", /^\/api\/jobs\/([\w-]+)\/delete$/, (_req, _res, [id]) => {
  const j = getJob(id);
  if (!j) throw new HttpError(404, "Not found");
  if (ACTIVE_STATUSES.includes(j.status)) throw new HttpError(400, "המשימה עדיין רצה — אפשר למחוק אחרי שתסתיים");
  for (const o of JSON.parse(j.outputs ?? "[]") as { path: string }[]) {
    try {
      const file = libraryPath(o.path);
      // A file that was reused as a saved reference stays on disk so that reference keeps working.
      if (db.prepare("SELECT 1 FROM assets WHERE path = ?").get(file)) continue;
      fs.rmSync(file, { force: true });
      fs.rmSync(file.replace(/\.[^./\\]+$/, ".json"), { force: true });
    } catch {
      // Already gone or outside the library: nothing to remove.
    }
  }
  db.prepare("UPDATE jobs SET deleted = 1, outputs = '[]' WHERE id = ?").run(id);
  return { ok: true };
});

route("POST", /^\/api\/jobs\/([\w-]+)\/cancel$/, (_req, _res, [id]) => {
  cancelJob(id);
  return publicJob(getJob(id)!);
});

// ---------------- remote access ----------------
// Owner-requested: use the studio from any of his computers. Off until switched on in the UI (on this Mac).
// When on, the app listens on all interfaces (home Wi-Fi, Tailscale) and every non-local request must carry
// the access token (link ?token=… once, then an HttpOnly cookie). Rotating the token revokes old links.

const TOKEN_COOKIE = "shai_studio_token";

function isLocal(req: http.IncomingMessage) {
  const a = req.socket.remoteAddress || "";
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}

const remoteEnabled = () => getSetting("remote_enabled") === "1";

function remoteToken() {
  let t = getSetting("remote_token");
  if (!t) {
    t = crypto.randomBytes(24).toString("base64url");
    setSetting("remote_token", t);
  }
  return t;
}

function tokenMatches(given: string | undefined) {
  const expected = Buffer.from(remoteToken());
  const actual = Buffer.from(given || "");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function cookie(req: http.IncomingMessage, name: string) {
  return String(req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
}

/** Returns true when the request was fully handled (redirect after token login). */
function authorizeRemote(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  if (!remoteEnabled()) throw new HttpError(403, "Remote access is off");
  const queryToken = url.searchParams.get("token");
  if (queryToken && tokenMatches(queryToken)) {
    url.searchParams.delete("token");
    res.writeHead(302, {
      "Set-Cookie": `${TOKEN_COOKIE}=${queryToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`,
      Location: url.pathname + url.search,
    });
    res.end();
    return true;
  }
  if (!tokenMatches(cookie(req, TOKEN_COOKIE))) throw new HttpError(401, "Open Shai Studio with your access link");
  return false;
}

function remoteLinks() {
  const token = remoteToken();
  const links: { label: string; url: string }[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      const label = a.address.startsWith("100.") ? "Tailscale — works anywhere" : `Home network only (${name})`;
      links.push({ label, url: `http://${a.address}:${config.port}/?token=${token}` });
    }
  }
  return links;
}

route("GET", /^\/api\/remote$/, (req) => {
  if (!isLocal(req)) throw new HttpError(403, "Local only");
  return { enabled: remoteEnabled(), links: remoteEnabled() ? remoteLinks() : [] };
});

route("POST", /^\/api\/remote$/, async (req) => {
  if (!isLocal(req)) throw new HttpError(403, "Local only");
  const body = await readJsonBody(req);
  if (body.rotate) setSetting("remote_token", crypto.randomBytes(24).toString("base64url"));
  if (typeof body.enabled === "boolean") {
    setSetting("remote_enabled", body.enabled ? "1" : "0");
    setImmediate(listen);
  }
  return { enabled: remoteEnabled(), links: remoteEnabled() ? remoteLinks() : [] };
});

// ---------------- static ----------------

route("GET", /^\/library\/(.+)$/, (req, res, [rel]) => sendFile(res, libraryPath(decodeURIComponent(rel)), req));

route("GET", /^\/(.*)$/, (req, res, [rel]) => {
  const file = path.resolve(paths.web, rel || "index.html");
  if (!file.startsWith(paths.web)) throw new HttpError(404, "Not found");
  sendFile(res, file, req);
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://localhost");
  try {
    // Local callers: reject DNS-rebinding Hosts. Remote callers (only when enabled): require the access token.
    // Every API call also needs a custom header so other websites in the browser can't trigger paid requests.
    if (isLocal(req)) {
      const host = String(req.headers.host || "").replace(/:\d+$/, "");
      if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new HttpError(403, "Forbidden host");
    } else if (authorizeRemote(req, res, url)) {
      return;
    }
    if (url.pathname.startsWith("/api/") && req.headers["x-studio"] !== "1") throw new HttpError(403, "Missing X-Studio header");
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.pattern);
      if (!m) continue;
      const out = await r.handler(req, res, m.slice(1), url);
      if (!res.headersSent) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(out ?? {}));
      }
      return;
    }
    throw new HttpError(404, "Not found");
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 400;
    if (!res.headersSent) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  }
});

// This app spends money: localhost only, unless the owner switches on token-protected remote access.
let firstListen = true;
function listen() {
  const host = remoteEnabled() ? "0.0.0.0" : "127.0.0.1";
  const start = () =>
    server.listen(config.port, host, () => {
      console.log(`Remote access: ${remoteEnabled() ? "ON (access link required from other devices)" : "off"}`);
      if (!firstListen) return;
      firstListen = false;
      const keys = keyStatus();
      console.log(`Shai Studio running at http://localhost:${config.port}${config.mock ? "  [MOCK MODE — no API calls, no cost]" : ""}`);
      console.log(`Library: ${paths.library}`);
      console.log(`Backup: ${backupState().dir ?? "off (no Google Drive folder found; set STUDIO_BACKUP)"}`);
      console.log(`Keys (${paths.env}, picked up live): fal ${keys.fal ? "✓" : "✗ missing"} · ModelArk ${keys.modelark ? "✓" : "✗ missing"} · EvoLink ${keys.evolink ? "✓" : "– (optional)"}`);
    });
  if (server.listening) {
    server.close(start);
    server.closeAllConnections();
  } else {
    start();
  }
}

cleanStoredNames();
startWorker();
if (!config.mock) startBackups();
listen();
