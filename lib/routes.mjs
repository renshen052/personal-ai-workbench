import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  cpSync,
} from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import {
  groups,
  validName,
  createBlank,
  resolveContext,
  safeDir,
  privateDir,
} from "./workspace.mjs";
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
  if (!groups.includes(item.group)) throw Error("路由类型无效");
}

export function dispatch(cmd, [input, path], options = {}) {
  if (cmd === "map" && !input) return catalog;
  if (cmd === "map") return dispatch("route", [input]).children;
  if (existsSync(join(root, ".local"))) safeDir(join(root, ".local"));
  const file = join(root, ".local", "spaces.json");
  const routes = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  if (cmd === "spaces") return { 个人: vault, ...routes };
  const [key, ...segments] = (input || "").split("/");
  if (![key, ...segments].every(validName))
    throw Error("请指定工作库或用途，完整列表见 map");
  if (segments.length && cmd === "register")
    throw Error("register 只登记顶层，子层按目录查找");
  if (options.prefer && cmd !== "route") throw Error("--prefer 仅适用于 route");
  if (options.group && cmd !== "init-space")
    throw Error("--group 仅适用于 init-space");
  if (segments.length && cmd === "init-space") {
    if (!options.group) throw Error("新建子层请指定 --group");
    const top = dispatch("route", [key]);
    return resolveContext(top, segments, { createGroup: options.group });
  }
  const item = names.get(key);
  const name = item?.name ?? key;
  const selected = item?.jobSkills?.[key] ?? item?.skill;
  if (name === "个人") {
    if (cmd !== "route") throw Error("个人空间使用 npm run setup");
    if (segments.length) throw Error("请从顶层工作库名称开始");
    return resolveContext(
      {
        name,
        group: item.group,
        directory: root,
        instructions: join(root, "AGENTS.md"),
        truth: item.truth,
        storage: vault,
        skill: join(root, ".agents/skills", selected, "SKILL.md"),
      },
      [],
      options,
    );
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
      if (!template && !groups.includes(options.group))
        throw Error("新建自定义工作区请指定 --group");
      if (item) resolveContext({ template, name, group: item.group }, []);
      if (item && options.group && options.group !== item.group)
        throw Error("模板分组不匹配");
      if (Object.hasOwn(routes, name)) throw Error("已登记，保留原工作库");
      if (!template)
        path = createBlank(
          safeDir(join(root, "private"), true),
          options.group,
          name,
        );
      else {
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
    resolveContext({ name, directory: dest }, []);
    routes[name] = dest;
    atomic(file, JSON.stringify(routes, null, 2), true);
  }
  if (!Object.hasOwn(routes, name)) {
    if (!template)
      throw Error("未登记工作库。请查 map 和 spaces，或说明具体用途");
    return resolveContext(
      {
        name,
        group: item.group,
        mode: "仅预览模板",
        template,
        truth: item.truth,
        next: "按需登记已有工作库，或运行 npm run desk -- init-space " + name,
      },
      segments,
      options,
    );
  }
  const directory = routes[name];
  const instructions = join(directory, "AGENTS.md");
  const storedGroup = privateDir(directory)
    ? relative(join(root, "private"), directory).split(/[/\\]/)[0]
    : undefined;
  const group =
    item?.group ?? (groups.includes(storedGroup) ? storedGroup : undefined);
  if (
    !existsSync(directory) ||
    realpathSync(directory) !== directory ||
    !lstatSync(instructions, { throwIfNoEntry: false })?.isFile()
  )
    throw Error("工作库已移动或缺少 AGENTS.md，请核实后重新登记");
  const result = resolveContext(
    {
      name,
      group,
      mode: "已登记，按目标规则操作",
      directory,
      truth: segments.length ? undefined : item?.truth,
    },
    segments,
    options,
  );
  if (!segments.length && selected) result.skill = result.skills[selected];
  return result;
}
