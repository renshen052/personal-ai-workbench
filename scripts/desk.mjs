import { createSpace, vault, dirs } from "../lib/local-space.mjs";
import { privateDir } from "../lib/workspace.mjs";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { dispatch } from "../lib/routes.mjs";
import { parseArgs } from "node:util";

function run() {
  const {
    positionals: [cmd = "home", ...args],
    values: o,
  } = parseArgs({
    allowPositionals: true,
    options: {
      ...Object.fromEntries(
        "title when evidence source scope replaces by kind key file group prefer space"
          .split(" ")
          .map((k) => [k, { type: "string" }]),
      ),
      ...Object.fromEntries(
        "current history all".split(" ").map((k) => [k, { type: "boolean" }]),
      ),
    },
  });
  if (["map", "spaces", "route", "init-space", "register"].includes(cmd)) {
    if (o.space !== undefined) throw Error("路由命令请直接指定工作区路径");
    return dispatch(cmd, args, o);
  }
  if (o.group !== undefined || o.prefer !== undefined)
    throw Error("记录命令请使用 --space");
  let storage = vault,
    label = "个人";
  if (o.space !== undefined) {
    const target = dispatch("route", [o.space]);
    if (!target.directory || !privateDir(target.directory))
      throw Error(
        "--space 仅支持已启用的 private 工作区，外部库按原库规则操作",
      );
    storage = join(target.directory, "个人空间");
    label = target.path;
  }
  const { profile, restrict, add, get, find, summary, index } = createSpace(
    storage,
    label,
  );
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
  if (cmd === "restrict") return restrict(args[0]);
  if (cmd === "show") return get(args[0]);
  if (cmd === "find") return find(args.join(" "), o).map(summary);
  if (cmd === "impact") {
    const { id } = get(args[0]);
    return find("", { all: true, history: true })
      .filter((d) =>
        [d.source, d.evidence, d.replaces, d.when, d.body].some((v) =>
          v?.includes(id),
        ),
      )
      .map(summary);
  }

  throw Error(
    "home | profile [01–06 | check] | add " +
      Object.keys(dirs)
        .filter((kind) => kind !== "profile")
        .join("/") +
      " 正文 | show ID | find 词 | impact ID | restrict ID | map | spaces | init-space 名称 | register 名称 目录 | route 名称",
  );
}
try {
  console.log(JSON.stringify(run(), null, 2));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
