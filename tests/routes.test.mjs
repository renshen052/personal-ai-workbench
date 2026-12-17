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
  assert.equal(dest("岗位匹配"), "职业发展");
  assert.equal(dest("周刊选稿"), "所见所闻");
  assert.equal(dest("接入教程"), "Agent实践");
  assert.equal(dest("提炼方法"), "工程方法");
  assert.equal(dest("查作者原话"), "参考资料");
  assert.equal(dest("普通待办"), "个人");
  assert.throws(() => dispatch("route", ["../private"]));
});
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "workbench-router-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const part of [
    "lib",
    "scripts",
    "package.json",
    "config",
    "领域",
    "AGENTS.md",
    ".agents",
    "作品",
    "收件箱",
    "资源",
    "项目",
  ])
    cpSync(join(root, part), join(dir, part), { recursive: true });
  const run = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, ["scripts/desk.mjs", ...args], {
        cwd: dir,
        env: { ...process.env, WORKBENCH_SPACE: join(dir, "个人空间") },
        encoding: "utf8",
        stdio: "pipe",
      }),
    );
  return { dir, run };
}
test("每个模板可独立启用，预览无写入，路由断开不回落到样例", (t) => {
  const { dir, run } = fixture(t);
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
  assert.throws(() => run("register", "测试", join(dir, "项目", "职业发展")));
  assert.throws(() => run("route", "未知主题"));
  run("register", "外部项目", user.directory + "-moved");
  assert.equal(run("route", "外部项目").directory, user.directory + "-moved");
  const registry = join(dir, ".local", "spaces.json");
  writeFileSync(registry, JSON.stringify({ 职业: user.directory + "-moved" }));
  assert.equal(run("route", "岗位匹配").directory, user.directory + "-moved");
});

test("路径按层合并偏好、累加限制、隔离兄弟技能，任务覆盖只生效一次", (t) => {
  const { run, dir } = fixture(t);
  const key = "菜谱/智能配菜/推荐验证";
  assert.ok(run("route", key).template);
  assert.throws(() => run("add", "note", "不写模板", "--space", key));
  run("init-space", "菜谱");
  writeFileSync(
    join(dir, ".local", "workspace.json"),
    JSON.stringify({ preferences: { 语言: "中英双语" } }),
  );
  const current = run("route", key, "--prefer", '{"详略":"详细"}');
  assert.equal(current.preferences.语言, "中英双语");
  assert.equal(current.preferences.详略, "详细");
  assert.equal(current.preferenceSources.受众, "菜谱产品/智能配菜/推荐验证");
  assert.ok(current.restrictions.includes("不自动下单"));
  assert.ok(current.restrictions.includes("只使用合成样本"));
  assert.ok(
    current.skills["meal-plan"] &&
      current.skills["check-menu"] &&
      current.skills["route-work"],
  );
  assert.equal(current.instructionsChain.length, 5);
  assert.ok(current.instructionsChain.every(existsSync));
  assert.equal(run("route", key).preferences.详略, "简洁");
  const other = run("route", "菜谱/食材知识");
  assert.equal(other.preferences.受众, "家庭用户");
  assert.equal(other.skills["check-menu"], undefined);
  assert.throws(() => run("route", "菜谱/../职业"));
  assert.throws(() => run("route", "菜谱//智能配菜"));
  writeFileSync(
    join(current.directory, "workspace.json"),
    '{"permissions":"all"}',
  );
  assert.throws(() => run("route", key));
});
test("任意私有子层按需创建，独立规则与笔记，不修改父层或其他同名子项目", (t) => {
  const { run } = fixture(t);
  for (const k of ["甲", "乙"]) {
    run("init-space", k, "--group", "领域");
    run("init-space", k + "/试点", "--group", "项目");
    run("init-space", k + "/试点/周报", "--group", "作品");
  }
  const key = "甲/试点/周报";
  assert.throws(() => run("init-space", key, "--group", "项目"));
  assert.equal(run("map", "甲/试点")[0].name, "周报");
  const r = run("route", key);
  assert.ok(existsSync(r.instructions));
  const note = run("add", "note", "只在甲中", "--space", key);
  assert.equal(run("show", note.id, "--space", key).body, "只在甲中");
  assert.deepEqual(run("find", "只在甲中", "--all"), []);
  assert.deepEqual(run("find", "只在甲中", "--space", "甲/试点"), []);
  assert.deepEqual(run("find", "只在甲中", "--space", "乙/试点/周报"), []);
  assert.throws(() => run("show", note.id, "--space", "乙/试点/周报"));
});
