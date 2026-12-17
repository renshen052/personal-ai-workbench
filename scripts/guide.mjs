import assert from "node:assert/strict";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { root } from "../lib/local-space.mjs";
import { groups } from "../lib/workspace.mjs";

const read = (path) => readFileSync(join(root, path), "utf8");
const esc = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const expected = new Set();
for (const parent of [".agents", ...groups]) {
  for (const name of readdirSync(join(root, parent), { recursive: true })) {
    if (name.endsWith("SKILL.md"))
      expected.add(join(parent, name).split(sep).join("/"));
  }
}
const lines = [];
let group;
for (const line of read("docs/技能速查.md").split(/\r?\n/)) {
  if (line.startsWith("## ")) {
    if (group) lines.push("</article>");
    group = line.slice(3);
    lines.push("<article><h3>" + esc(group) + "</h3>");
  }
  if (!line.startsWith("| [")) continue;
  const cols = line
    .split("|")
    .slice(1, -1)
    .map((s) => s.trim());
  assert.ok(group && cols.length === 4 && cols.every(Boolean), line);
  const [link, when, example, outcome] = cols;
  const [, title, path] = link.match(/^\[([^\]]+)\]\(\.\.\/(.+)\)$/) ?? [];
  assert.ok(expected.delete(path), "技能重复或路径无效 " + link);
  const [, id] = read(path).match(/^name: ([a-z0-9-]+)$/m) ?? [];
  assert.ok(id && path.endsWith(".agents/skills/" + id + "/SKILL.md"), path);
  assert.ok(!lines.some((l) => l.includes('id="' + id + '"')), id);
  const scope =
    path.split(".agents/")[0].split("/").filter(Boolean).join(" › ") ||
    "根目录 · 共用技能";
  lines.push(`<details id="${id}"><summary><b>${esc(title)}<code>${id}</code></b><span>${esc(when)}</span></summary>
<div class="answer"><small>${esc(scope)}</small><div class="sample">${esc(example)}</div><button data-copy>复制示例</button><p><b>预期结果　</b>${esc(outcome)}</p></div></details>`);
}
assert.deepEqual([...expected], [], "有技能尚未写进速查表");
lines.push("</article>");
const original = read("README.html");
const start = "<!-- skills:start -->",
  end = "<!-- skills:end -->";
assert.ok(
  original.indexOf(start) > 0 &&
    original.indexOf(end) > original.indexOf(start),
);
const html =
  original.slice(0, original.indexOf(start) + start.length) +
  "\n" +
  lines.join("\n") +
  "\n" +
  original.slice(original.indexOf(end));
for (const [, target] of html.matchAll(/href="#([^"]+)"/g))
  assert.ok(html.includes('id="' + target + '"'), target);
if (process.argv.includes("--write"))
  writeFileSync(join(root, "README.html"), html);
else assert.ok(original === html, "技能速查与网页不一致，请运行 npm run guide");
