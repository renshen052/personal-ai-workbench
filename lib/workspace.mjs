import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { root, atomic } from "./local-space.mjs";

export const groups = [
  "核心中枢",
  "日常事务",
  "领域",
  "项目",
  "资源",
  "作品",
  "收件箱",
  "系统能力",
];
export const validName = (key) =>
  typeof key === "string" &&
  /^[\p{L}\d_-]{1,36}$/u.test(key) &&
  !(key in Object.prototype);
const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
const file = (path) => stat(path)?.isFile();

export function safeDir(path, create = false) {
  if (!stat(path) && create) mkdirSync(path, { mode: 0o700 });
  if (!stat(path)?.isDirectory() || realpathSync(path) !== path)
    throw Error("目录缺失或含链接 " + path);
  return path;
}
export function privateDir(path) {
  const rel = relative(join(root, "private"), path);
  return rel && !isAbsolute(rel) && !/^\.\.([/\\]|$)/.test(rel);
}

function children(dir) {
  const result = new Map();
  for (const group of groups) {
    const base = join(dir, group);
    if (!stat(base)?.isDirectory()) continue;
    for (const child of readdirSync(base, { withFileTypes: true })) {
      if (!child.isDirectory() || !validName(child.name)) continue;
      const directory = join(base, child.name);
      if (!file(join(directory, "AGENTS.md"))) continue;
      if (result.has(child.name))
        throw Error("同一层的工作区名称重复：" + child.name);
      result.set(child.name, { group, name: child.name, directory });
    }
  }
  return result;
}

export function createBlank(base, group, name) {
  if (!groups.includes(group) || !validName(name))
    throw Error("请用 --group 指定八类职责之一");
  const parent = safeDir(join(base, group), true);
  const directory = join(parent, name);
  if (stat(directory)) throw Error("该位置已存在，不覆盖");
  mkdirSync(directory, { mode: 0o700 });
  atomic(
    join(directory, "AGENTS.md"),
    [
      "# " + name,
      "",
      "本工作区负责「" + group + "」中的「" + name + "」。",
      "先读本层 workspace.json 和本次任务所需的材料。上级隐私与操作限制继续有效。",
      "进入子工作区时读取对应 AGENTS.md。只回报必要结果、验证依据和未决事项。",
      "未取得授权不跨库复制、发布或删除。",
      "",
      "## 本层约定",
      "",
      "按需填写目标、事实来源和验收方法。",
      "",
    ].join("\n"),
  );
  atomic(
    join(directory, "workspace.json"),
    '{"preferences":{},"restrictions":[]}\n',
  );
  return directory;
}

function merge(ctx, path, level, temporary) {
  if (!temporary && !stat(path)) return;
  if (!temporary && !file(path)) throw Error("配置须为普通文件 " + path);
  const data = temporary
    ? { preferences: JSON.parse(temporary) }
    : JSON.parse(readFileSync(path, "utf8"));
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    Object.keys(data).some((k) => !["preferences", "restrictions"].includes(k))
  )
    throw Error("只支持 preferences 和 restrictions，不支持授予权限");
  const { preferences = {}, restrictions = [] } = data;
  if (
    !preferences ||
    typeof preferences !== "object" ||
    Array.isArray(preferences) ||
    !Array.isArray(restrictions) ||
    restrictions.some((r) => typeof r !== "string" || !r.trim())
  )
    throw Error("偏好须为键值表，限制须为文本列表");
  for (const [k, v] of Object.entries(preferences)) {
    if (!validName(k) || typeof v !== "string" || !v.trim())
      throw Error("偏好需使用短名称和文本值");
    ctx.preferences[k] = v;
    ctx.preferenceSources[k] = level;
  }
  ctx.restrictions = [...new Set([...ctx.restrictions, ...restrictions])];
}
function layer(ctx, dir, label, config) {
  safeDir(dir);
  const rules = join(dir, "AGENTS.md");
  if (!file(rules)) throw Error("缺少工作区规则 " + rules);
  ctx.instructionsChain.push(rules);
  merge(ctx, config ?? join(dir, "workspace.json"), label);
  const base = join(dir, ".agents", "skills");
  if (!stat(join(dir, ".agents"))?.isDirectory() || !stat(base)?.isDirectory())
    return;
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || !validName(entry.name)) continue;
    const path = join(base, entry.name, "SKILL.md");
    if (file(path)) ctx.skills[entry.name] = path;
  }
}

// 只沿选中的路径加载规则与偏好，兄弟节点只列出名称。
export function resolveContext(
  top,
  segments,
  { prefer, createGroup, templateOnly = false } = {},
) {
  const ctx = {
    instructionsChain: [],
    preferences: {},
    preferenceSources: {},
    restrictions: [],
    skills: {},
  };
  layer(ctx, root, "全局", join(root, "config/workspace.json"));
  if (!templateOnly) merge(ctx, join(root, ".local/workspace.json"), "本机");
  let directory = top.directory ?? top.template;
  let name = top.name;
  let path = name;
  let group = top.group;
  if (directory !== root) {
    if (group && file(join(root, group, "AGENTS.md")))
      ctx.instructionsChain.push(join(root, group, "AGENTS.md"));
    layer(ctx, directory, path);
  }
  let choices = directory === root ? new Map() : children(directory);
  for (const [i, segment] of segments.entries()) {
    let child = choices.get(segment);
    if (createGroup && i === segments.length - 1) {
      if (child) throw Error("该子工作区已存在");
      if (!top.directory || !privateDir(directory))
        throw Error("只可在已启用的 private 工作区创建子层");
      child = {
        group: createGroup,
        name: segment,
        directory: createBlank(directory, createGroup, segment),
      };
    }
    if (!child)
      throw Error("未找到子工作区 " + segment + "，请核对父层和 AGENTS.md");
    ({ directory, name, group } = child);
    path += "/" + name;
    const rules = join(directory, "..", "AGENTS.md");
    if (file(rules)) ctx.instructionsChain.push(rules);
    layer(ctx, directory, path);
    choices = children(directory);
  }
  if (prefer) merge(ctx, null, "本次任务", prefer);
  const preview = !!top.template;
  return {
    ...top,
    name,
    group,
    path,
    ...ctx,
    ...(segments.length ? { skill: undefined, truth: undefined } : {}),
    ...(preview
      ? { template: directory }
      : { directory, instructions: join(directory, "AGENTS.md") }),
    children: [...choices.values()].map(({ name, group }) => ({
      name,
      group,
      path: path + "/" + name,
    })),
  };
}
