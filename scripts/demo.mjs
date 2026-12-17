// 仅在新建的临时目录里演练。每一步启动新进程，检验持久化。
import { mkdtempSync, rmSync, cpSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { root, dirs } from "../lib/local-space.mjs";

const space = mkdtempSync(join(tmpdir(), "desk-demo-"));
function desk(...args) {
  return JSON.parse(execFileSync(process.execPath, [join(root, "scripts/desk.mjs"), ...args], {
    env: { ...process.env, WORKBENCH_SPACE: space }, encoding: "utf8",
  }));
}
try {
  desk("home");
  const note = desk("add", "note", "下次读书会试试每人十分钟。");
  assert.deepEqual(desk("find", "--current"), []);
  console.log("1 · 只记原话，还没有现行决定。", note.body);
  const decide = (body, source, ...args) => desk("add", "decision", body,
    "--source", source, "--when", "读书会常规场", "--current", ...args);
  const old = decide("每人十分钟。", note.id + "，模拟本人确认");
  console.log("2 · 模拟本人确认。", old.body);
  const next = decide("每人五分钟，作者专场另定。", "模拟复盘，给讨论留时间", "--replaces", old.id);
  assert.equal(desk("show", old.id).state, "已替代");
  assert.equal(desk("find", "--current").length, 1);
  assert.equal(desk("find", "--history").length, 3);
  assert.ok(desk("impact", old.id)[0].includes(next.id));
  console.log("3 · 改口后再查。", desk("show", next.id).body);
  console.log("4 · 旧版仍可追溯。", desk("show", old.id).body);
  cpSync(join(root, "examples/profile"), join(space, dirs.profile), {recursive:true});
  console.log("5 · 虚构画像校验。", desk("profile", "check"));
} finally {
  rmSync(space, { recursive: true, force: true });
}
