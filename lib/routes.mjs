import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  cpSync,
} from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { root, vault, atomic } from "./local-space.mjs";

export const catalog = JSON.parse(
  readFileSync(join(root, "config/routes.json"), "utf8"),
);
const names = new Map();
for (const item of catalog) {
  for (const key of [item.name, ...(item.aliases ?? []), ...item.jobs]) {
    if (
      !/^[\p{L}\d_-]{1,36}$/u.test(key) ||
      names.has(key) ||
      key in Object.prototype
    )
      throw Error("路由重名或无效 " + key);
    names.set(key, item);
  }
  if (!["日常", "领域", "知识库", "项目"].includes(item.group))
    throw Error("路由类型无效");
}

export function dispatch(cmd, [key, path]) {
  if (cmd === "map") return catalog;
  const file = join(root, ".local", "spaces.json");
  const routes = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  if (cmd === "spaces") return { 个人: vault, ...routes };
  if (!key || !/^[\p{L}\d_-]{1,36}$/u.test(key) || key in Object.prototype)
    throw Error("请指定工作库或用途，完整列表见 map");
  const item = names.get(key);
  const name = item?.name ?? key;
  const selected = item?.jobSkills?.[key] ?? item?.skill;
  if (name === "个人") {
    if (cmd !== "route") throw Error("个人空间使用 npm run setup");
    return {
      name,
      directory: root,
      instructions: join(root, "AGENTS.md"),
      truth: item.truth,
      storage: vault,
      skill: join(root, ".agents/skills", selected, "SKILL.md"),
    };
  }
  // 兼容旧版用户直接用“职业”等别名登记的目录。不改写磁盘上的旧配置。
  if (item && !Object.hasOwn(routes, name)) {
    const previous = (item.aliases ?? []).filter((a) =>
      Object.hasOwn(routes, a),
    );
    if (previous.length > 1 && !(cmd === "register" && key === name))
      throw Error("发现多个旧库，请核实后用规范名称登记");
    if (previous.length === 1 && cmd !== "register")
      routes[name] = routes[previous[0]];
  }
  const template = item && join(root, item.group, name);
  if (cmd === "init-space" || cmd === "register") {
    if (item?.jobs.includes(key)) throw Error("请用工作库名称登记");
    if (cmd === "init-space") {
      if (!template) throw Error("未知模板，请使用 register 登记自有目录");
      if (Object.hasOwn(routes, name)) throw Error("已登记，保留原工作库");
      for (const base of [
        join(root, "private"),
        join(root, "private", item.group),
      ]) {
        if (!existsSync(base)) mkdirSync(base, { mode: 0o700 });
        if (!lstatSync(base).isDirectory()) throw Error("私有目录不能是链接");
      }
      path = join(root, "private", item.group, name);
      if (existsSync(path)) throw Error("已有目录，请核对后用 register 登记");
      cpSync(template, path, {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
    }
    if (!path) throw Error("请指定要登记的本机目录");
    const dest = realpathSync(path);
    const rel = relative(root, dest);
    if (!isAbsolute(rel) && !/^\.\.([/\\]|$)|^private[/\\]/.test(rel))
      throw Error("请将真实工作库放在仓库外或 private 子目录内");
    if (
      !lstatSync(join(dest, "AGENTS.md"), { throwIfNoEntry: false })?.isFile()
    )
      throw Error("工作库需要 AGENTS.md");
    routes[name] = dest;
    atomic(file, JSON.stringify(routes, null, 2), true);
  }
  if (!Object.hasOwn(routes, name)) {
    if (!template)
      throw Error("未登记工作库。请查 map 和 spaces，或说明具体用途");
    return {
      name,
      mode: "仅预览模板",
      template,
      truth: item.truth,
      next: "按需登记已有工作库，或运行 npm run desk -- init-space " + name,
    };
  }
  const directory = routes[name];
  const instructions = join(directory, "AGENTS.md");
  if (
    !existsSync(directory) ||
    realpathSync(directory) !== directory ||
    !lstatSync(instructions, { throwIfNoEntry: false })?.isFile()
  )
    throw Error("工作库已移动或缺少 AGENTS.md，请核实后重新登记");
  const skill =
    selected && join(directory, ".agents/skills", selected, "SKILL.md");
  return {
    name,
    mode: "已登记，按目标规则操作",
    directory,
    instructions,
    skill: skill && existsSync(skill) ? skill : undefined,
    truth: item?.truth,
  };
}
