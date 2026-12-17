// 仅在新建的临时目录里演练。每一步启动新进程，检验持久化。
import { mkdtempSync, rmSync, cpSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { resolveContext } from "../lib/workspace.mjs";
import { root, dirs } from "../lib/local-space.mjs";

const space = mkdtempSync(join(tmpdir(), "desk-demo-"));
function desk(...args) {
  return JSON.parse(
    execFileSync(process.execPath, [join(root, "scripts/desk.mjs"), ...args], {
      env: { ...process.env, WORKBENCH_SPACE: space },
      encoding: "utf8",
    }),
  );
}
try {
  const example = resolveContext(
    {
      name: "职业发展",
      group: "项目",
      template: join(root, "项目", "职业发展"),
    },
    ["FDE求职"],
    { templateOnly: true },
  );
  console.log("按层读规则 · " + example.path);
  for (const [key, value] of Object.entries(example.preferences))
    console.log(
      key + " · " + value + " （来自" + example.preferenceSources[key] + "）",
    );
  console.log("保留限制 · " + example.restrictions.join("、") + "\n");
  const routes = desk("map");
  const career = routes.find((item) => item.name === "职业发展");
  console.log("从经历到面试 · 按用途查技能，不读取个人履历");
  for (const job of ["经历核验", "简历改写", "岗位匹配", "面试准备", "面试复盘"]) {
    const skill = career.jobSkills[job] ?? career.skill;
    assert.ok(example.skills[skill], job);
    console.log(job + " → " + skill);
  }
  console.log("\n同一个报修助手项目，三个去处（按用途预览，不读取真实资料）");
  for (const job of ["交付验收", "岗位匹配", "周刊选稿"]) {
    const entry = routes.find((item) => item.jobs.includes(job));
    console.log(
      job + " → " + entry.group + "/" + entry.name + " · " + entry.truth,
    );
  }
  console.log("\n换一次对话，检查刚才的原话和决定");
  desk("home");
  const note = desk("add", "note", "下次读书会试试每人十分钟。");
  assert.deepEqual(desk("find", "--current"), []);
  console.log("1 · 只记原话，还没有现行决定。", note.body);
  const decide = (body, source, ...args) =>
    desk(
      "add",
      "decision",
      body,
      "--source",
      source,
      "--when",
      "读书会常规场",
      "--current",
      ...args,
    );
  const old = decide("每人十分钟。", note.id + "，模拟本人确认");
  console.log("2 · 模拟本人确认。", old.body);
  const next = decide(
    "每人五分钟，作者专场另定。",
    "模拟复盘，给讨论留时间",
    "--replaces",
    old.id,
  );
  assert.equal(desk("show", old.id).state, "已替代");
  assert.equal(desk("find", "--current").length, 1);
  assert.equal(desk("find", "--history").length, 3);
  assert.ok(desk("impact", old.id)[0].includes(next.id));
  console.log("3 · 改口后再查。", desk("show", next.id).body);
  console.log("4 · 旧版仍可追溯。", desk("show", old.id).body);
  cpSync(join(root, "examples/profile"), join(space, dirs.profile), {
    recursive: true,
  });
  console.log("5 · 虚构画像校验。", desk("profile", "check"));
} finally {
  rmSync(space, { recursive: true, force: true });
}
