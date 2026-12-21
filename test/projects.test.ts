import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

process.env.STUDIO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "studio-test-"));
const { db } = await import("../server/db.ts");
const { addLabels } = await import("../server/labels.ts");
const P = await import("../server/projects.ts");

const insert = (id: string, created: string, outputs: unknown[], extra = "") =>
  db.prepare(`INSERT INTO jobs (id, model, prompt, params, refs, status, provider, cost_estimate, created_at, month, outputs) VALUES (?, 'x', 'p', '{}', '[]', 'done', 'x', 0, ?, '2026-01', ?)`).run(id, created, JSON.stringify(outputs));

test("create, update, list and delete a project", () => {
  const p = P.createProject({ name: "\u200Fסרט א", seq: [{ jobId: "a", index: 0 }, { jobId: "b", index: 1, trimStart: 3 }, { nope: 1 }] });
  assert.equal(p.name, "סרט א");
  assert.equal(P.publicProject(p).count, 2);
  const u = P.updateProject(p.id, { seq: [{ jobId: "a", index: 0 }], fileName: "קובץ" })!;
  const full = P.publicProject(u, true);
  assert.equal(full.count, 1);
  assert.equal(full.state.name, "קובץ");
  assert.equal(P.listProjects().length, 1);
  assert.equal(P.deleteProject(p.id), true);
  assert.equal(P.deleteProject(p.id), false);
});

test("a project keeps its record after a join and shows the joined file only while it exists", () => {
  const p = P.createProject({ name: "x" });
  insert("joined", "2026-01-05", [{ path: "a.mp4", kind: "video" }]);
  P.markJoined(p.id, "joined");
  assert.equal(P.publicProject(P.getProject(p.id)!).joinedJobId, "joined");
  db.prepare("UPDATE jobs SET deleted = 1 WHERE id = 'joined'").run();
  assert.equal(P.publicProject(P.getProject(p.id)!).joinedJobId, null);
});

test("a project from a label takes the labelled videos oldest first and skips the rest", () => {
  insert("v2", "2026-01-02", [{ path: "2.mp4", kind: "video" }, { path: "2.png", kind: "image" }]);
  insert("v1", "2026-01-01", [{ path: "1.mp4", kind: "video" }]);
  insert("img", "2026-01-03", [{ path: "3.png", kind: "image" }]);
  insert("arch", "2026-01-04", [{ path: "4.mp4", kind: "video" }]);
  db.prepare("UPDATE jobs SET archived = 1 WHERE id = 'arch'").run();
  addLabels(["v1", "v2", "img", "arch"], ["סצנה"]);
  const p = P.createProject({ label: "סצנה" });
  assert.equal(p.name, "פרויקט סצנה");
  assert.deepEqual(P.publicProject(p, true).state.seq.map((x) => `${x.jobId}:${x.index}`), ["v1:0", "v2:0"]);
});

test("duplicate copies the arrangement under a new id", () => {
  const p = P.createProject({ name: "מקור", seq: [{ jobId: "a", index: 0 }] });
  const d = P.duplicateProject(p.id)!;
  assert.notEqual(d.id, p.id);
  assert.equal(d.name, "מקור (עותק)");
  assert.equal(P.publicProject(d).count, 1);
});

test("a long timeline is stored whole, not cut at the join limit", () => {
  const seq = Array.from({ length: 100 }, (_, i) => ({ jobId: `j${i}`, index: 0 }));
  assert.equal(P.publicProject(P.createProject({ name: "ארוך", seq })).count, 100);
});
