import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// A throwaway data folder, so the real library is never touched.
process.env.STUDIO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "studio-test-"));
const { db } = await import("../server/db.ts");
const { addLabels, allLabels, cleanStoredNames, parseLabels, removeLabel } = await import("../server/labels.ts");

const insert = (id: string, title: string | null = null, deleted = 0) =>
  db.prepare("INSERT INTO jobs (id, model, prompt, params, refs, status, provider, cost_estimate, created_at, month, title, deleted) VALUES (?, 'x', 'p', '{}', '[]', 'done', 'x', 0, '2026-01-01', '2026-01', ?, ?)").run(id, title, deleted);
const labelsOf = (id: string) => parseLabels((db.prepare("SELECT labels FROM jobs WHERE id = ?").get(id) as any).labels);

test("adding a label keeps the existing ones and never duplicates", () => {
  insert("a"); insert("b"); insert("gone", null, 1);
  assert.equal(addLabels(["a", "b", "gone", "missing"], ["סצנה 1"]), 2);
  assert.equal(addLabels(["a"], ["חוף", "סצנה 1"]), 1);
  assert.deepEqual(labelsOf("a"), ["סצנה 1", "חוף"]);
  assert.deepEqual(labelsOf("b"), ["סצנה 1"]);
  assert.deepEqual(labelsOf("gone"), []);
  assert.equal(addLabels(["a"], ["סצנה 1"]), 0);
});

test("label list counts files and removal drops one label", () => {
  assert.equal(allLabels().find((l) => l.label === "סצנה 1")?.count, 2);
  assert.equal(removeLabel(["a", "b"], "סצנה 1"), 2);
  assert.deepEqual(labelsOf("a"), ["חוף"]);
  assert.deepEqual(labelsOf("b"), []);
  assert.equal(allLabels().some((l) => l.label === "סצנה 1"), false);
});

test("one-time clean-up strips invisible marks from saved names only once", () => {
  insert("t", "\u200Fשם ★\u200E");
  cleanStoredNames();
  assert.equal((db.prepare("SELECT title FROM jobs WHERE id = 't'").get() as any).title, "שם ★");
});
