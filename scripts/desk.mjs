import {
  restrict,
  add,
  find,
  get,
  index,
  summary,
  profile,
  dirs,
} from "../lib/local-space.mjs";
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
  if (["map", "spaces", "route", "init-space", "register"].includes(cmd))
    return dispatch(cmd, args);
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
