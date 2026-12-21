import { db, getSetting, setSetting } from "./db.ts";

// Removes only invisible characters (RTL/LTR marks, zero-width, bidi controls, control codes, fillers).
// Emoji, stars (★) and ordinary symbols stay. A zero-width joiner stays only when it glues two emoji together.
const INVISIBLE = /[\p{Cf}\p{Cc}\u2028\u2029\u034F\u115F\u1160\u17B4\u17B5\u3164\uFFA0]/gu;
const PICTO = /[\p{Extended_Pictographic}\uFE0F]/u;

export function cleanText(input: unknown): string {
  const s = String(input ?? "");
  const cleaned = s.replace(INVISIBLE, (ch, offset: number) => {
    const code = ch.codePointAt(0)!;
    if (code >= 0xe0020 && code <= 0xe007f) { // tag characters count only as the tail of a subdivision flag (🏴 + tags)
      const before = [...s.slice(0, offset)];
      while (before.length && (before[before.length - 1].codePointAt(0) ?? 0) >= 0xe0020 && (before[before.length - 1].codePointAt(0) ?? 0) <= 0xe007f) before.pop();
      return before.pop()?.codePointAt(0) === 0x1f3f4 ? ch : ""; // the run must start right after the black flag
    }
    if (code === 0x200d) {
      const prev = [...s.slice(0, offset)].pop() ?? "";
      const next = [...s.slice(offset + 1)][0] ?? "";
      if (PICTO.test(prev) && PICTO.test(next)) return ch;
    }
    return [0x09, 0x0a, 0x0d, 0x2028, 0x2029].includes(code) ? " " : ""; // line breaks become a space; the rest vanish
  });
  return cleaned.replace(/\s+/g, " ").trim();
}

export const MAX_LABEL_LENGTH = 50;
export const MAX_LABELS_PER_FILE = 20;

export function cleanLabel(input: unknown): string {
  return [...cleanText(input)].slice(0, MAX_LABEL_LENGTH).join("").trim(); // by code points, so an emoji is never cut in half
}

export function parseLabels(raw: string | null | undefined): string[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

// Adds labels to the files' existing ones (never replaces). Returns how many files changed.
export function addLabels(ids: string[], labels: unknown[]): number {
  const add = [...new Set(labels.map(cleanLabel).filter(Boolean))];
  if (!add.length) return 0;
  let changed = 0;
  const get = db.prepare("SELECT labels FROM jobs WHERE id = ? AND deleted = 0");
  db.exec("BEGIN");
  try {
  const set = db.prepare("UPDATE jobs SET labels = ? WHERE id = ?");
  for (const id of ids) {
    const row = get.get(id) as { labels: string | null } | undefined;
    if (!row) continue;
    const have = parseLabels(row.labels);
    const next = [...have, ...add.filter((l) => !have.includes(l))].slice(0, MAX_LABELS_PER_FILE);
    if (next.length === have.length) continue;
    set.run(JSON.stringify(next), id);
    changed++;
  }
  db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return changed;
}

export function removeLabel(ids: string[], label: unknown): number {
  const target = cleanLabel(label);
  if (!target) return 0;
  let changed = 0;
  const get = db.prepare("SELECT labels FROM jobs WHERE id = ?");
  const set = db.prepare("UPDATE jobs SET labels = ? WHERE id = ?");
  db.exec("BEGIN");
  try {
  for (const id of ids) {
    const row = get.get(id) as { labels: string | null } | undefined;
    if (!row) continue;
    const have = parseLabels(row.labels);
    const next = have.filter((l) => l !== target);
    if (next.length === have.length) continue;
    set.run(next.length ? JSON.stringify(next) : null, id);
    changed++;
  }
  db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return changed;
}

export function allLabels(): { label: string; count: number }[] {
  return db
    .prepare(
      `SELECT j.value AS label, COUNT(*) AS count FROM jobs, json_each(jobs.labels) AS j
       WHERE jobs.deleted = 0 AND jobs.labels IS NOT NULL GROUP BY j.value ORDER BY count DESC, label ASC`,
    )
    .all() as { label: string; count: number }[];
}

// One-time clean-up of names saved before invisible characters were stripped on input.
export function cleanStoredNames() {
  if (getSetting("namesCleaned") === "1") return;
  const rows = db.prepare("SELECT id, title, labels FROM jobs WHERE title IS NOT NULL OR labels IS NOT NULL").all() as { id: string; title: string | null; labels: string | null }[];
  const setTitle = db.prepare("UPDATE jobs SET title = ? WHERE id = ?");
  const setLabels = db.prepare("UPDATE jobs SET labels = ? WHERE id = ?");
  for (const r of rows) {
    if (r.title != null) {
      const t = cleanText(r.title);
      if (t !== r.title) setTitle.run(t || null, r.id);
    }
    const have = parseLabels(r.labels);
    const next = [...new Set(have.map(cleanLabel).filter(Boolean))];
    if (r.labels != null && JSON.stringify(next) !== JSON.stringify(have)) setLabels.run(next.length ? JSON.stringify(next) : null, r.id);
  }
  // A joined file's prompt mirrors its title.
  const joins = db.prepare("SELECT id, prompt FROM jobs WHERE model = 'join'").all() as { id: string; prompt: string }[];
  for (const r of joins) {
    const t = cleanText(r.prompt);
    if (t !== r.prompt) db.prepare("UPDATE jobs SET prompt = ? WHERE id = ?").run(t, r.id);
  }
  setSetting("namesCleaned", "1");
}
