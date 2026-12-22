import crypto from "node:crypto";
import { db, getJob, now, type JobRow } from "./db.ts";
import { cleanText } from "./labels.ts";
import { cleanTransition } from "./transitions.ts";

// A project is a named, saved arrangement of the composer: which files, in what order, with what trims.
// It keeps only references to library files (job ids), never copies, and survives a successful join.
export type ProjectItem = { jobId: string; index: number; trimStart: number; trimEnd: number; transition?: string; transitionDur?: number };
export type ProjectRow = { id: string; name: string; state: string; joined_job_id: string | null; created_at: string; updated_at: string };

const MAX_ITEMS = 500; // storage cap only; the join itself refuses more than 60 and says so, so nothing is dropped silently

export function cleanItems(raw: unknown): ProjectItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x) => x && typeof x.jobId === "string")
    .slice(0, MAX_ITEMS)
    .map((x) => ({
      jobId: x.jobId,
      index: Math.max(0, Math.floor(Number(x.index) || 0)),
      trimStart: Math.max(0, Math.floor(Number(x.trimStart) || 0)),
      trimEnd: Math.max(0, Math.floor(Number(x.trimEnd) || 0)),
      ...cleanTransition(x),
    }));
}

const cleanName = (v: unknown, fallback: string) => [...cleanText(v)].slice(0, 100).join("") || fallback;

export function publicProject(r: ProjectRow, full = false) {
  const st = JSON.parse(r.state) as { seq?: ProjectItem[]; name?: string };
  const joined = r.joined_job_id ? getJob(r.joined_job_id) : undefined;
  return {
    id: r.id,
    name: r.name,
    count: st.seq?.length ?? 0,
    joinedJobId: joined && !joined.deleted ? joined.id : null,
    created_at: r.created_at,
    updated_at: r.updated_at,
    ...(full ? { state: { seq: st.seq ?? [], name: st.name ?? "" } } : {}),
  };
}

export function listProjects() {
  return (db.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all() as ProjectRow[]).map((r) => publicProject(r));
}

export function getProject(id: string) {
  return db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
}

export function createProject(input: { name?: unknown; seq?: unknown; fileName?: unknown; label?: unknown }) {
  let seq = cleanItems(input.seq);
  const label = typeof input.label === "string" ? cleanText(input.label) : "";
  if (label) seq = seqFromLabel(label);
  const id = crypto.randomUUID();
  const t = now();
  const name = cleanName(input.name, label ? `פרויקט ${label}` : "פרויקט חדש");
  db.prepare("INSERT INTO projects (id, name, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, name, JSON.stringify({ seq, name: cleanText(input.fileName) }), t, t);
  return getProject(id)!;
}

// Every video file carrying the label, oldest first, as a ready timeline.
export function seqFromLabel(label: string): ProjectItem[] {
  const rows = db
    .prepare(
      `SELECT * FROM jobs WHERE status = 'done' AND deleted = 0 AND archived = 0 AND model != 'prompt-assistant'
       AND json_valid(labels) AND EXISTS (SELECT 1 FROM json_each(jobs.labels) WHERE value = ?) ORDER BY created_at ASC`,
    )
    .all(label) as JobRow[];
  const out: ProjectItem[] = [];
  for (const j of rows) {
    (JSON.parse(j.outputs ?? "[]") as { kind: string }[]).forEach((o, index) => {
      if (o.kind === "video" && out.length < MAX_ITEMS) out.push({ jobId: j.id, index, trimStart: 0, trimEnd: 0 });
    });
  }
  return out;
}

export function updateProject(id: string, input: { name?: unknown; seq?: unknown; fileName?: unknown }) {
  const r = getProject(id);
  if (!r) return undefined;
  const st = JSON.parse(r.state) as { seq?: ProjectItem[]; name?: string };
  const seq = input.seq !== undefined ? cleanItems(input.seq) : st.seq ?? [];
  const fileName = input.fileName !== undefined ? cleanText(input.fileName) : st.name ?? "";
  const name = input.name !== undefined ? cleanName(input.name, r.name) : r.name;
  db.prepare("UPDATE projects SET name = ?, state = ?, updated_at = ? WHERE id = ?").run(name, JSON.stringify({ seq, name: fileName }), now(), id);
  return getProject(id)!;
}

export function duplicateProject(id: string) {
  const r = getProject(id);
  if (!r) return undefined;
  const nid = crypto.randomUUID();
  const t = now();
  db.prepare("INSERT INTO projects (id, name, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run(nid, [...`${r.name} (עותק)`].slice(0, 100).join(""), r.state, t, t);
  return getProject(nid)!;
}

export function deleteProject(id: string) {
  return db.prepare("DELETE FROM projects WHERE id = ?").run(id).changes > 0;
}

export function markJoined(id: string, jobId: string) {
  db.prepare("UPDATE projects SET joined_job_id = ?, updated_at = ? WHERE id = ?").run(jobId, now(), id);
}
