import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  cpSync,
  rmSync,
  existsSync,
  writeFileSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { root } from "../lib/local-space.mjs";
import { catalog, dispatch } from "../lib/routes.mjs";

test("主题相同，随目标选择主位置，含糊词不猜库", () => {
  const dest = (key) => catalog.find((i) => i.jobs.includes(key))?.name;
  assert.equal(dest("交付验收"), "FDE交付");
  assert.equal(dest("岗位匹配"), "个人简历");
  assert.equal(dest("周刊选稿"), "所见所闻");
  assert.equal(dest("接入教程"), "Agent实践");
  assert.equal(dest("提炼方法"), "方法论");
  assert.equal(dest("查作者原话"), "读书笔记");
  assert.equal(dest("普通待办"), "个人");
  assert.throws(() => dispatch("route", ["../private"]));
});
test("每个模板可独立启用，预览无写入，路由断开不回落到样例", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "workbench-router-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const part of [
    "lib",
    "scripts",
    "package.json",
    "config",
    "领域",
    "知识库",
    "项目",
  ])
    cpSync(join(root, part), join(dir, part), { recursive: true });
  const run = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, ["scripts/desk.mjs", ...args], {
        cwd: dir,
        encoding: "utf8",
        stdio: "pipe",
      }),
    );
  for (const c of catalog.slice(1)) {
    const preview = run("route", c.jobs[0]);
    assert.ok(preview.template && !preview.directory);
    assert.ok(!existsSync(join(dir, "private", c.group, c.name)));
    const live = run("init-space", c.name);
    assert.ok(existsSync(live.skill));
    assert.ok(existsSync(live.instructions));
    assert.equal(run("route", c.jobs[0]).directory, live.directory);
  }
  assert.ok(
    run("route", "岗位匹配").skill.endsWith(join("job-matching", "SKILL.md")),
  );
  assert.ok(
    run("route", "面试准备").skill.endsWith(join("interview", "SKILL.md")),
  );
  const user = run("route", "职业");
  writeFileSync(user.instructions, "独有约定");
  assert.throws(() => run("init-space", "简历"));
  assert.equal(readFileSync(user.instructions, "utf8"), "独有约定");
  renameSync(user.directory, user.directory + "-moved");
  assert.throws(() => run("route", "个人简历"));
  assert.throws(() => run("register", "测试", join(dir, "领域", "个人简历")));
  assert.throws(() => run("route", "FDE"));
  run("register", "外部项目", user.directory + "-moved");
  assert.equal(run("route", "外部项目").directory, user.directory + "-moved");
  const registry = join(dir, ".local", "spaces.json");
  writeFileSync(registry, JSON.stringify({ 职业: user.directory + "-moved" }));
  assert.equal(run("route", "岗位匹配").directory, user.directory + "-moved");
});
