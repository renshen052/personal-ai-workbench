import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { profileFiles, checkProfile } from "../lib/personal-profile.mjs";

const space = mkdtempSync(join(tmpdir(), "workbench-profile-"));
process.env.WORKBENCH_SPACE = space;
after(() => rmSync(space, { recursive: true, force: true }));
const { root, dirs, init, add, find, index, profile } =
  await import("../lib/local-space.mjs");
const cli = (...args) =>
  JSON.parse(
    execFileSync(process.execPath, [join(root, "scripts/desk.mjs"), ...args], {
      encoding: "utf8",
    }),
  );
const folder = join(space, dirs.profile);
const summary = (n) =>
  [
    "# 我是谁",
    "## 个人定位",
    "甲".repeat(n - 3),
    "## 个人底色",
    "乙",
    "## 核心优势与潜在局限",
    "丙",
    "## 与 AI 协作偏好",
    "丁",
  ].join("\n");
const fixture = () =>
  new Map(
    profileFiles.map((f, i) => [
      f,
      i
        ? "# " + f.slice(3, -3) + "\n分册" + i + " [我是谁](01%20我是谁.md)"
        : summary(560),
    ]),
  );

test("overview and separate volume reads are isolated, indexed once, and never inferred as current", () => {
  init();
  for (const [file, body] of fixture()) writeFileSync(join(folder, file), body);
  mkdirSync(join(folder, "历史版本"));
  writeFileSync(join(folder, "历史版本", "旧版.md"), "# 我是谁\n旧结论");
  const old = join(space, dirs.mind, "之前的画像.md");
  writeFileSync(
    old,
    '---\n{"id":"old","state":"已替代","scope":"个人","date":"2026-01-01"}\n---\n# 我是谁\n旧结论',
  );
  assert.deepEqual(cli("profile", "check"), { pages: 6, characters: 560 });
  assert.equal(cli("profile").body, summary(560));
  assert.match(cli("profile", "03").body, /分册2/);
  assert.throws(() => profile("../"), /profile/);
  assert.throws(() => add("profile", "新档案"), /不另建/);
  assert.equal(find("我是谁").length, 1);
  assert.equal(find("个人画像")[0].title, "我是谁");
  assert.equal(find("我是谁", { history: true }).length, 2);
  assert.equal(find("旧结论").length, 0);
  assert.equal(find("分册2")[0].kind, "profile");
  assert.equal(find("", { kind: "profile" }).length, 6);
  assert.equal(find("", { current: true }).length, 0);
  assert.equal(find("个人画像", { scope: "职业" }).length, 0);
  index();
  const home = decodeURIComponent(readFileSync(join(space, "首页.md"), "utf8"));
  for (const f of profileFiles)
    assert.equal(home.split(dirs.profile + "/" + f).length, 2);
  assert.doesNotMatch(home, /之前的画像|旧结论/);
  writeFileSync(join(folder, profileFiles[2]), "---\n{broken");
  assert.equal(cli("profile").body, summary(560));
  assert.throws(() => profile("check"), /损坏/);
});

test("fixed profile structure rejects missing, duplicate and empty pages plus source dumps", () => {
  const pages = fixture();
  pages.delete(profileFiles[2]);
  assert.throws(() => checkProfile(pages), /缺少/);
  assert.throws(
    () => checkProfile(fixture().set("新版.md", "重复入口")),
    /额外/,
  );
  assert.throws(
    () => checkProfile(fixture().set(profileFiles[2], "# 认知演化\n")),
    /正文/,
  );
  const check = (body) => checkProfile(fixture().set(profileFiles[0], body));
  for (const n of [500, 800]) assert.equal(check(summary(n)).characters, n);
  for (const n of [499, 801]) assert.throws(() => check(summary(n)), /500–800/);
  assert.throws(
    () => check(summary(600).replace("个人底色", "个人定位")),
    /四节/,
  );
  assert.throws(() => check(summary(600) + "\n> 引用"), /分册/);
  assert.throws(
    () => check(summary(600) + "\n[依据](https://example.org)"),
    /分册/,
  );
});
