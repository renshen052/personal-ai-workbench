import {
  add,
  find,
  get,
  index,
  summary,
  profile,
  vault,
  dirs,
  root,
  atomic,
} from "../lib/local-space.mjs";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

function run() {
  const {
    positionals: [cmd = "home", ...args],
    values: o,
  } = parseArgs({
    allowPositionals: true,
    options: {
      ...Object.fromEntries(
        "title when evidence source scope replaces by kind key file"
          .split(" ")
          .map((k) => [k, { type: "string" }]),
      ),
      ...Object.fromEntries(
        "current history all".split(" ").map((k) => [k, { type: "boolean" }]),
      ),
    },
  });
  if (cmd === "profile") return profile(args[0]);
  if (cmd === "home") return index();
  if (cmd === "add") {
    const [kind, ...text] = args;
    const result = add(
      kind,
      o.file ? readFileSync(o.file, "utf8") : text.join(" "),
      o,
    );
    index();
    return result;
  }
  if (cmd === "show") return get(args[0]);
  if (cmd === "find") return find(args.join(" "), o).map(summary);
  if (cmd === "impact") {
    const { id } = get(args[0]);
    return find("", { all: true, history: true })
      .filter((d) =>
        [d.source, d.evidence, d.replaces, d.body].some((v) => v?.includes(id)),
      )
      .map(summary);
  }
  const file = join(root, ".local", "spaces.json");
  const routes = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  if (cmd === "register") {
    const [name, path] = args;
    if (
      !/^[\p{L}\d_-]{1,36}$/u.test(name) ||
      name === "个人" ||
      name in Object.prototype
    )
      throw Error("工作库名称无效");
    const dest = realpathSync(path);
    if (!statSync(dest).isDirectory() || !existsSync(join(dest, "AGENTS.md")))
      throw Error("工作库需要 AGENTS.md");
    routes[name] = dest;
    atomic(file, JSON.stringify(routes, null, 2), true);
  }
  if (["spaces", "register"].includes(cmd)) return { 个人: vault, ...routes };
  if (cmd === "route") {
    if (args[0] === "个人")
      return { directory: root, instructions: join(root, "AGENTS.md") };
    if (!Object.hasOwn(routes, args[0])) throw Error("未登记工作库");
    if (!existsSync(join(routes[args[0]], "AGENTS.md")))
      throw Error("工作库已移动或缺少 AGENTS.md");
    return {
      directory: routes[args[0]],
      instructions: join(routes[args[0]], "AGENTS.md"),
    };
  }
  throw Error(
    "home | profile [01–06 | check] | add " +
      Object.keys(dirs)
        .filter((kind) => kind !== "profile")
        .join("/") +
      " 正文 | show ID | find 词 | impact ID | spaces | register 名称 目录 | route 名称",
  );
}
try {
  console.log(JSON.stringify(run(), null, 2));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
