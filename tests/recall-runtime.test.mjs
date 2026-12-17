import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RecallRuntime } from "../lib/recall-runtime.mjs";

test("Recall Runtime indexes Yuque-derived documents and filters invalid or quiet memories", () => {
  const directory = mkdtempSync(join(tmpdir(), "recall-"));
  const runtime = new RecallRuntime({ databasePath: join(directory, "recall.sqlite") });
  try {
    runtime.index([
      {
        sourceType: "yuque-doc",
        sourceId: "1",
        title: "Action Kernel 当前决定",
        body: "引入 Action Kernel 管理 Commitment 和 Action。",
        sourceUrl: "https://example.invalid/example/book/current",
        validity: "current",
        activationScope: "current_project"
      },
      {
        sourceType: "yuque-doc",
        sourceId: "2",
        title: "旧的任务方案",
        body: "过去曾决定所有 Action 状态继续放在语雀。",
        sourceUrl: "https://example.invalid/example/book/old",
        validity: "superseded",
        activationScope: "global_recall"
      },
      {
        sourceType: "yuque-doc",
        sourceId: "3",
        title: "仅显式恢复",
        body: "Action Kernel 的敏感实验记录。",
        sourceUrl: "https://example.invalid/example/book/private",
        validity: "current",
        activationScope: "explicit_only"
      }
    ]);
    assert.deepEqual(runtime.search("Action Kernel", { proactive: true }), []);
    assert.deepEqual(runtime.search("Action Kernel", { proactive: true, projectSource: "wrong" }), []);
    const normal = runtime.search("Action Kernel", { projectSource: "yuque-doc" });
    assert.deepEqual(normal.map((item) => item.source_id).sort(), ["1", "3"]);
    const history = runtime.search("Action 状态 语雀", { includeSuperseded: true });
    assert.equal(history.some((item) => item.source_id === "2"), true);
    const proactive = runtime.search("Action Kernel", { proactive: true, projectSource: "yuque-doc" });
    assert.deepEqual(proactive.map((item) => item.source_id), ["1"]);
    assert.equal(runtime.status().documents, 3);
  } finally {
    runtime.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Recall reconciliation removes stale mirrors while erasure tombstones block re-indexing", () => {
  const directory = mkdtempSync(join(tmpdir(), "recall-lifecycle-"));
  const runtime = new RecallRuntime({ databasePath: join(directory, "recall.sqlite"), clock: () => new Date("2026-08-10T01:00:00.000Z") });
  const document = (sourceId, title) => ({
    sourceType: "yuque-doc:book-1",
    sourceId,
    title,
    body: `${title} 的正文`,
    sourceUrl: `https://example.invalid/example/book/${sourceId}`,
    validity: "current",
    activationScope: "current_project"
  });
  try {
    runtime.startSync("yuque-doc:book-1");
    runtime.progressSync("yuque-doc:book-1", { seen: 2, indexed: 0 });
    runtime.index([document("1", "保留"), document("2", "删除")]);
    assert.equal(runtime.reconcile("yuque-doc:book-1", ["1"]).removed, 1);
    runtime.finishSync("yuque-doc:book-1", { status: "succeeded", seen: 1, indexed: 1 });
    runtime.remove("yuque-doc:book-1", "1", { reason: "owner-requested-erasure" });
    const blocked = runtime.index([document("1", "不应复活")]);
    assert.equal(blocked.indexed, 0);
    assert.equal(blocked.skipped_tombstones, 1);
    assert.equal(runtime.isTombstoned("yuque-doc:book-1", "1"), true);
    assert.equal(runtime.status().documents, 0);
    assert.equal(runtime.status().tombstones, 1);
    assert.equal(runtime.status().sync[0].last_status, "succeeded");
    runtime.restoreSource("yuque-doc:book-1", "1");
    runtime.index([document("1", "允许恢复")]);
    assert.equal(runtime.status().documents, 1);
  } finally {
    runtime.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("检索命中保留索引标识，不替调用者确认当前决定", () => {
  const dir = mkdtempSync(join(tmpdir(),"recall-scope-"));
  const runtime = new RecallRuntime({databasePath:join(dir,"index.sqlite")});
  try {
    runtime.index([{sourceType:"demo",sourceId:"a",title:"旧版提案",body:"已被替代",
      sourceUrl:"https://example.invalid/a",validity:"current"}]);
    const [hit]=runtime.search("提案");
    assert.equal(hit.indexed_validity,"current");
    assert.equal(hit.validity,"unknown");
    assert.match(hit.usage_note,/候选/);
  } finally { runtime.close(); rmSync(dir,{recursive:true,force:true}); }
});
