import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionGateway } from "../lib/action-kernel.mjs";

function fixture(now = "2026-08-10T01:00:00.000Z") {
  const directory = mkdtempSync(join(tmpdir(), "action-kernel-"));
  const gateway = new ActionGateway({
    databasePath: join(directory, "kernel.sqlite"),
    clock: () => new Date(now),
    timezone: "Asia/Shanghai",
    staleCommitmentDays: 14,
    supportFocusLimit: 2
  });
  return {
    gateway,
    cleanup() {
      gateway.close();
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

test("Commitment creation is idempotent and enforces one active result per project", () => {
  const { gateway, cleanup } = fixture();
  try {
    const input = {
      title: "Action Kernel v1 可真实运行",
      projectRef: "yuque-project:personal-ai-workbench",
      doneWhen: "状态迁移和 Attention 测试通过",
      operationId: "op-create-c1"
    };
    const first = gateway.createCommitment(input);
    const repeated = gateway.createCommitment(input);
    assert.equal(repeated.id, first.id);
    assert.equal(gateway.listCommitments().length, 1);
    assert.throws(() => gateway.createCommitment({ ...input, title: "different" }), /different request/);
    assert.throws(() => gateway.createCommitment({ ...input, operationId: "op-create-c2" }), /UNIQUE constraint failed/);
  } finally {
    cleanup();
  }
});

test("Action state transitions require evidence and optimistic revision", () => {
  const { gateway, cleanup } = fixture();
  try {
    const commitment = gateway.createCommitment({ title: "完成 v2 alpha", doneWhen: "纵切可运行", operationId: "op-c" });
    const action = gateway.createAction({ title: "实现 Gateway", commitmentRef: commitment.id, operationId: "op-a" });
    assert.throws(() => gateway.transitionAction(action.id, "done", { expectedRevision: 1, reason: "完成", operationId: "op-d1" }), /evidenceRefs/);
    const done = gateway.transitionAction(action.id, "done", { expectedRevision: 1, reason: "测试通过", evidenceRefs: ["git:test"], operationId: "op-d2" });
    assert.equal(done.status, "done");
    assert.equal(done.revision, 2);
    assert.throws(() => gateway.transitionAction(action.id, "cancelled", { expectedRevision: 1, reason: "旧请求", operationId: "op-d3" }), /Invalid Action transition/);
    assert.throws(() => gateway.transitionCommitment(commitment.id, "fulfilled", { expectedRevision: 1, reason: "验收", operationId: "op-f1" }), /evidenceRefs/);
    const fulfilled = gateway.transitionCommitment(commitment.id, "fulfilled", { expectedRevision: 1, reason: "纵切通过", evidenceRefs: ["git:test"], operationId: "op-f2" });
    assert.equal(fulfilled.status, "fulfilled");
  } finally {
    cleanup();
  }
});

test("Attention distinguishes scheduled Actions from stalled Commitments", () => {
  const { gateway, cleanup } = fixture();
  try {
    const scheduledCommitment = gateway.createCommitment({ title: "计划中的阶段", doneWhen: "到期执行", operationId: "op-c1" });
    gateway.createAction({ title: "未来再做", commitmentRef: scheduledCommitment.id, deferUntil: "2026-08-20T01:00:00.000Z", operationId: "op-a1" });
    const stalledCommitment = gateway.createCommitment({ title: "没有下一步", doneWhen: "补齐 Action", operationId: "op-c2" });
    const attention = gateway.attention();
    assert.equal(attention.items.some((item) => item.id === scheduledCommitment.id && item.reason_code === "stalled"), false);
    assert.equal(attention.items.some((item) => item.id === stalledCommitment.id && item.reason_code === "stalled"), true);
  } finally {
    cleanup();
  }
});

test("Waiting follow-up and Daily Focus limits are deterministic", () => {
  const { gateway, cleanup } = fixture();
  try {
    const commitment = gateway.createCommitment({ title: "联调", doneWhen: "依赖完成", operationId: "op-c" });
    const waiting = gateway.createAction({ title: "等待接口", commitmentRef: commitment.id, operationId: "op-a1" });
    gateway.transitionAction(waiting.id, "waiting", {
      expectedRevision: 1,
      reason: "等待对方",
      waitingFor: "接口负责人",
      followUpAt: "2026-08-09T01:00:00.000Z",
      operationId: "op-wait"
    });
    assert.equal(gateway.attention().items.some((item) => item.id === waiting.id && item.reason_code === "follow_up"), true);

    const first = gateway.createAction({ title: "主任务", commitmentRef: commitment.id, operationId: "op-a2" });
    const second = gateway.createAction({ title: "辅助一", commitmentRef: commitment.id, operationId: "op-a3" });
    const third = gateway.createAction({ title: "辅助二", commitmentRef: commitment.id, operationId: "op-a4" });
    const fourth = gateway.createAction({ title: "辅助三", commitmentRef: commitment.id, operationId: "op-a5" });
    gateway.selectDailyFocus(first.id, { role: "primary", reason: "核心", operationId: "op-f1" });
    gateway.selectDailyFocus(second.id, { role: "support", reason: "支持", operationId: "op-f2" });
    gateway.selectDailyFocus(third.id, { role: "support", reason: "支持", operationId: "op-f3" });
    assert.throws(() => gateway.selectDailyFocus(fourth.id, { role: "support", reason: "超限", operationId: "op-f4" }), /limit is 2/);
  } finally {
    cleanup();
  }
});

test("Repeated Daily Focus requires fresh evidence from the third consecutive day", () => {
  const { gateway, cleanup } = fixture("2026-08-12T01:00:00.000Z");
  try {
    const commitment = gateway.createCommitment({ title: "防止机械续领", doneWhen: "过期项被重判", operationId: "op-c" });
    const action = gateway.createAction({ title: "需要重判的事项", commitmentRef: commitment.id, operationId: "op-a" });
    gateway.selectDailyFocus(action.id, { date: "2026-08-10", role: "primary", reason: "首日", operationId: "op-f1" });
    gateway.selectDailyFocus(action.id, { date: "2026-08-11", role: "primary", reason: "次日", operationId: "op-f2" });

    const item = gateway.attention().items.find((candidate) => candidate.id === action.id);
    assert.equal(item.reason_code, "stale_focus");
    assert.equal(item.focus_streak_days, 2);
    assert.equal(item.auto_claim_eligible, false);
    assert.throws(
      () => gateway.selectDailyFocus(action.id, { date: "2026-08-12", role: "primary", reason: "无证据续领", operationId: "op-f3" }),
      /freshEvidenceRef is required/
    );
    const selected = gateway.selectDailyFocus(action.id, {
      date: "2026-08-12",
      role: "primary",
      reason: "语雀今日日志明确继续",
      freshEvidenceRef: "yuque-doc:demo:2026-08-12-rizhi",
      operationId: "op-f4"
    });
    assert.equal(selected.fresh_evidence_ref, "yuque-doc:demo:2026-08-12-rizhi");
  } finally {
    cleanup();
  }
});

test("Completed or cancelled Actions no longer occupy the current Daily Focus view", () => {
  const { gateway, cleanup } = fixture();
  try {
    const action = gateway.createAction({ title: "今日已失效", projectRef: "yuque-project:test", operationId: "op-a" });
    gateway.selectDailyFocus(action.id, { role: "primary", reason: "早上领取", operationId: "op-f" });
    gateway.transitionAction(action.id, "cancelled", {
      expectedRevision: 1,
      reason: "当天确认过期",
      operationId: "op-cancel"
    });
    assert.deepEqual(gateway.currentView().daily_focus, []);
  } finally {
    cleanup();
  }
});

test("Intake processing is atomic, idempotent, and terminal sources do not revive", () => {
  const { gateway, cleanup } = fixture();
  try {
    const receipt = gateway.registerIntake({
      sourceType: "yuque-note",
      sourceId: "note-1",
      sourceHash: "hash-v1",
      capturedAt: "2026-08-10T00:00:00.000Z"
    });
    assert.equal(receipt.existing, false);
    const sameReceipt = gateway.registerIntake({
      sourceType: "yuque-note",
      sourceId: "note-1",
      sourceHash: "hash-v1",
      capturedAt: "2026-08-10T00:00:00.000Z"
    });
    assert.equal(sameReceipt.existing, true);
    assert.equal(sameReceipt.receipt_id, receipt.receipt_id);
    const result = gateway.processIntakeAsAction({
      receiptId: receipt.receipt_id,
      title: "核对审核结果",
      projectRef: "yuque-project:example",
      operationId: "op-intake-action"
    });
    const repeated = gateway.processIntakeAsAction({
      receiptId: receipt.receipt_id,
      title: "核对审核结果",
      projectRef: "yuque-project:example",
      operationId: "op-intake-action"
    });
    assert.equal(repeated.action.id, result.action.id);
    assert.equal(gateway.listActions().length, 1);
    assert.equal(gateway.listIntake()[0].status, "processed");
    const updatedSource = gateway.registerIntake({
      sourceType: "yuque-note",
      sourceId: "note-1",
      sourceHash: "hash-v2",
      capturedAt: "2026-08-10T00:30:00.000Z"
    });
    assert.equal(updatedSource.skipped, true);
    assert.equal(updatedSource.reason, "source_already_terminal");
  } finally {
    cleanup();
  }
});

test("Erasure redacts an Action and prevents its source from being re-ingested", () => {
  const { gateway, cleanup } = fixture();
  try {
    const receipt = gateway.registerIntake({
      sourceType: "yuque-note",
      sourceId: "note-sensitive",
      sourceHash: "hash-v1",
      capturedAt: "2026-08-10T00:00:00.000Z"
    });
    const { action } = gateway.processIntakeAsAction({
      receiptId: receipt.receipt_id,
      title: "不应继续保留的内容",
      operationId: "op-sensitive-create"
    });
    const erased = gateway.eraseAction(action.id, { expectedRevision: 1, operationId: "op-sensitive-erase" });
    assert.equal(erased.erased, true);
    const stored = gateway.listActions()[0];
    assert.equal(stored.title, "[erased]");
    assert.equal(stored.status, "cancelled");
    assert.deepEqual(stored.source_refs, []);
    const revived = gateway.registerIntake({
      sourceType: "yuque-note",
      sourceId: "note-sensitive",
      sourceHash: "hash-v2",
      capturedAt: "2026-08-10T01:00:00.000Z"
    });
    assert.equal(revived.skipped, true);
    assert.equal(revived.reason, "erasure_tombstone");
  } finally {
    cleanup();
  }
});

test("Commitment erasure redacts the result and all child Actions", () => {
  const { gateway, cleanup } = fixture();
  try {
    const commitment = gateway.createCommitment({
      title: "敏感阶段结果",
      doneWhen: "敏感验收条件",
      originRefs: ["yuque-note:secret-commitment"],
      operationId: "op-secret-commitment"
    });
    gateway.createAction({
      title: "敏感子动作",
      commitmentRef: commitment.id,
      sourceRefs: ["yuque-note:secret-action"],
      operationId: "op-secret-action"
    });
    const erased = gateway.eraseCommitment(commitment.id, { expectedRevision: 1, operationId: "op-secret-erase" });
    assert.equal(erased.erased_actions, 1);
    assert.equal(gateway.listCommitments()[0].title, "[erased]");
    assert.equal(gateway.listCommitments()[0].done_when, "[erased]");
    assert.equal(gateway.listActions()[0].title, "[erased]");
    assert.equal(gateway.listActions()[0].status, "cancelled");
    for (const sourceId of ["secret-commitment", "secret-action"]) {
      const receipt = gateway.registerIntake({
        sourceType: "yuque-note",
        sourceId,
        sourceHash: "new-hash",
        capturedAt: "2026-08-10T02:00:00.000Z"
      });
      assert.equal(receipt.reason, "erasure_tombstone");
    }
  } finally {
    cleanup();
  }
});

test("System runs, outbox delivery, current view, and experiment metrics are observable", () => {
  const { gateway, cleanup } = fixture();
  try {
    const run = gateway.beginRun({ skill: "sync-recall", trigger: "test" });
    gateway.finishRun(run.run_id, { status: "succeeded", verificationStatus: "readback-ok" });
    const commitment = gateway.createCommitment({ title: "可观测纵切", doneWhen: "状态可查询", operationId: "op-observable-c" });
    gateway.createAction({ title: "验证视图", commitmentRef: commitment.id, operationId: "op-observable-a" });
    gateway.recordExperiment({ metric: "stage_result", value: 1, note: "alpha foundation" });
    const pending = gateway.listOutbox({ status: "pending" });
    gateway.markOutbox(pending.map((item) => item.outbox_id), "delivered", { targetRef: "yuque:projection" });
    assert.equal(gateway.status().pending_outbox, 0);
    assert.equal(gateway.listRuns()[0].verification_status, "readback-ok");
    assert.equal(gateway.currentView().actions.length, 1);
    assert.equal(gateway.experimentReport().totals[0].total, 1);
  } finally {
    cleanup();
  }
});
