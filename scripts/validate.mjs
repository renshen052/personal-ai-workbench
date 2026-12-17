import "./guide.mjs";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import assert from "node:assert/strict";
import { groups, resolveContext } from "../lib/workspace.mjs";
import { catalog } from "../lib/routes.mjs";
import { root } from "../lib/local-space.mjs";
import { checkProfile } from "../lib/personal-profile.mjs";

const read = (name) => readFileSync(join(root, name), "utf8");
const profile = "examples/profile";
checkProfile(
  new Map(
    readdirSync(join(root, profile))
      .filter((f) => f.endsWith(".md"))
      .map((f) => [f, read(join(profile, f))]),
  ),
);
const skills = readdirSync(join(root, ".agents/skills"), {
  withFileTypes: true,
}).filter((f) => f.isDirectory());
for (const { name } of skills) {
  const skill = read(".agents/skills/" + name + "/SKILL.md");
  assert.ok(skill.startsWith("---\nname: " + name + "\ndescription: "), name);
}
for (const group of groups)
  assert.ok(read(join(group, "AGENTS.md")).trim(), group);
const checked = new Set();
function checkTree(top, segments = []) {
  const layer = resolveContext(top, segments, { templateOnly: true });
  assert.ok(!checked.has(layer.template), layer.path);
  checked.add(layer.template);
  for (const { name } of layer.children) checkTree(top, [...segments, name]);
}
for (const entry of catalog) {
  const base = entry.name === "个人" ? "" : join(entry.group, entry.name);
  assert.ok(read(join(base, "AGENTS.md")).trim(), entry.name);
  if (base)
    checkTree({
      template: join(root, base),
      name: entry.name,
      group: entry.group,
    });
  for (const name of new Set([
    entry.skill,
    ...Object.values(entry.jobSkills ?? {}),
  ])) {
    assert.match(name, /^[a-z0-9-]+$/);
    const skill = read(join(base, ".agents", "skills", name, "SKILL.md"));
    assert.ok(skill.startsWith("---\nname: " + name + "\ndescription: "), name);
  }
  for (const job of Object.keys(entry.jobSkills ?? {}))
    assert.ok(entry.jobs.includes(job), job);
}
const guide = read("docs/给AI的搭建指引.md")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;");
assert.ok(
  read("docs/我的个人AI工作台.html").includes(guide),
  "HTML 内嵌指引与独立版不一致",
);
for (const [, path] of read("README.md").matchAll(/\]\(([^)]+)\)/g)) {
  if (!path.startsWith("https:") && !path.startsWith("#"))
    assert.ok(existsSync(join(root, decodeURI(path.split("#")[0]))), path);
}
if (existsSync(join(root, ".git"))) {
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const privatePaths = [
    "个人空间/首页.md",
    ".local/spaces.json",
    "private/career/notes.md",
    ".env",
    "personal.sqlite",
  ];
  for (const path of privatePaths)
    git("check-ignore", "--no-index", "-q", path);
  for (const path of git("ls-files", "-z").split("\0").filter(Boolean)) {
    assert.doesNotMatch(
      path,
      /^(个人空间|\.local|private|\.cc-connect)\/|(^|\/)\.env|\.(sqlite.*|pem|key|toml|log)$/i,
    );
    assert.doesNotMatch(
      read(path),
      /(?:\/Users|\/home)\/[\w.-]+\/|-----BEGIN (?:RSA |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[a-zA-Z0-9]{30,}/,
      path,
    );
  }
}
console.log("示例画像、技能、两份指引、README 链接及适用的 Git 检查通过。");
