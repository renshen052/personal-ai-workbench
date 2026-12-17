import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  linkSync,
  unlinkSync,
} from "node:fs";
import { join, resolve, basename, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkProfile,
  profileFile,
  profileFiles,
} from "./personal-profile.mjs";

export const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
export const vault = resolve(
  process.env.WORKBENCH_SPACE || join(root, "个人空间"),
);
export const dirs = {
  profile: "核心中枢",
  note: "00 随记",
  day: "01 日志",
  project: "02 项目",
  method: "03 方法",
  ai: "04 AI 实践",
  mind: "05 元认知",
  decision: "06 现行判断",
  review: "07 回顾",
  fact: "08 重要事实",
  output: "09 正式材料",
};
const levels = {
  profile: 2,
  note: 1,
  day: 1,
  project: 1,
  method: 2,
  ai: 2,
  mind: 2,
  decision: 2,
  review: 1,
  fact: 3,
  output: 3,
};
export const digest = (s) => createHash("sha256").update(s).digest("hex");
export const today = () =>
  new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
export function atomic(file, body, replace = false) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + randomUUID() + ".tmp";
  writeFileSync(tmp, body, { mode: 0o600, flush: true });
  try {
    if (replace) renameSync(tmp, file);
    else linkSync(tmp, file);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
// Each CLI request selects one store. Indexes and restrictions never cross scopes.
export function createSpace(vault, label = "个人") {
  function init() {
    mkdirSync(vault, { recursive: true, mode: 0o700 });
    if (lstatSync(vault).isSymbolicLink()) throw Error("不支持软链接工作空间");
    for (const name of Object.values(dirs)) {
      const p = join(vault, name);
      if (label !== "个人" && !lstatSync(p, { throwIfNoEntry: false }))
        continue;
      mkdirSync(p, { recursive: true, mode: 0o700 });
      if (lstatSync(p).isSymbolicLink()) throw Error("不支持软链接目录");
    }
  }
  function readRecord(path, kind) {
    const raw = readFileSync(path, "utf8");
    const match = raw.match(/^---\n(\{[^\n]+\})\n---\n([\s\S]*)$/);
    if (!match && raw.startsWith("---\n{"))
      throw Error("记录头损坏 " + basename(path));
    const meta = match
      ? JSON.parse(match[1])
      : {
          id: digest(relative(vault, path)).slice(0, 14),
          scope: "个人",
          by: "未知",
          date: new Date(lstatSync(path).mtimeMs).toISOString(),
          state: "待核",
        };
    if (typeof meta.id !== "string" || !/^[\w-]+$/.test(meta.id))
      throw Error("ID 无效或重复 " + basename(path));
    const body = match ? match[2].trim() : raw.trim();
    return {
      ...meta,
      kind,
      path,
      body,
      title:
        body.match(/^# (.+)/m)?.[1] ||
        body.split("\n")[0].slice(0, 56) ||
        basename(path, ".md"),
      hash: digest(raw),
      level: levels[kind],
    };
  }

  // Load one page in isolation, even when unrelated notes cannot be parsed.
  function profile(number) {
    const folder = join(vault, dirs.profile);
    if (
      ![vault, folder].every((p) => existsSync(p) && lstatSync(p).isDirectory())
    )
      throw Error("未找到本机核心中枢目录");
    const page = (name) => {
      const path = join(folder, name);
      if (!existsSync(path) || !lstatSync(path).isFile())
        throw Error("找不到画像文件 " + name);
      const record = readRecord(path, "profile");
      if (existsSync(restrictedFile) && !list().some((d) => d.id === record.id))
        throw Error("该分册已停止使用");
      return record;
    };
    if (number !== "check") return page(profileFile(number));
    const names = readdirSync(folder).filter((name) => name.endsWith(".md"));
    return checkProfile(new Map(names.map((name) => [name, page(name).body])));
  }

  const restrictedFile = join(vault, ".restricted.json");
  function restrictions() {
    if (!existsSync(restrictedFile)) return new Set();
    const ids = JSON.parse(readFileSync(restrictedFile, "utf8"));
    if (
      !Array.isArray(ids) ||
      ids.some((id) => typeof id !== "string" || !/^[\w-]+$/.test(id))
    )
      throw Error("请检查停止使用清单");
    return new Set(ids);
  }
  function excluded(docs, blocked) {
    // 显式引用也可能出现在后补的正文中。只追踪已知编号。
    let count;
    do {
      count = blocked.size;
      for (const d of docs) {
        if (blocked.has(d.id)) continue;
        const refs = [d.source, d.evidence, d.replaces, d.when, d.body].join(
          "\n",
        );
        for (const id of blocked)
          if (refs.includes(id)) {
            blocked.add(d.id);
            break;
          }
      }
    } while (count !== blocked.size);
    return blocked;
  }
  function restrict(id) {
    const docs = records();
    if (!docs.some((d) => d.id === id)) throw Error("找不到本地记录");
    const blocked = restrictions();
    blocked.add(id);
    excluded(docs, blocked);
    atomic(restrictedFile, JSON.stringify([...blocked]), true);
    index();
    return { id, restrictedCount: blocked.size, scope: "本机 desk，保留原件" };
  }
  function list() {
    const docs = records();
    const blocked = excluded(docs, restrictions());
    return docs.filter((d) => !blocked.has(d.id));
  }
  function records() {
    init();
    const docs = [];
    for (const [kind, name] of Object.entries(dirs)) {
      const folder = join(vault, name);
      if (!existsSync(folder)) continue;
      for (const f of readdirSync(folder, { withFileTypes: true })) {
        if (!f.isFile() || !f.name.endsWith(".md")) continue;
        if (kind === "profile" && !profileFiles.includes(f.name)) continue;
        const record = readRecord(join(folder, f.name), kind);
        if (docs.some((x) => x.id === record.id))
          throw Error("ID 重复 " + f.name);
        docs.push(record);
      }
    }
    const old = new Set();
    for (const d of docs) {
      if (d.state !== "现行") continue;
      if (
        d.by !== "本人" ||
        d.level < 2 ||
        !d.source?.trim() ||
        !d.when?.trim() ||
        (d.level === 3 && !d.evidence?.trim())
      ) {
        d.state = "待核";
        continue;
      }
      if (!d.replaces) continue;
      const prior = docs.find((x) => x.id === d.replaces);
      if (
        !prior ||
        prior.kind !== d.kind ||
        prior.scope !== d.scope ||
        old.has(d.replaces) ||
        prior.id === d.id
      ) {
        d.state = "待核";
        continue;
      }
      old.add(d.replaces);
    }
    for (const d of docs) if (old.has(d.id)) d.state = "已替代";
    return docs.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }
  function get(id) {
    const d = list().find((d) => d.id === id);
    if (!d) throw Error("找不到本地记录 " + id);
    return d;
  }
  function add(kind, body, o = {}) {
    init();
    if (kind === "profile")
      throw Error("个人画像由 personal-profile 维护，不另建文件");
    const level = levels[kind];
    if (!Object.hasOwn(dirs, kind) || !body?.trim())
      throw Error("请提供有效类别及正文");
    const scope = o.scope || "个人",
      by = o.by || "本人";
    if (!["本人", "外部", "AI", "未知"].includes(by))
      throw Error("作者应为本人、外部、AI 或未知");
    if (level >= 2 && (!o.source?.trim() || !o.when?.trim()))
      throw Error("请写明依据 --source 和适用范围 --when");
    if (level === 3 && !o.evidence?.trim())
      throw Error("重要事实和正式材料必须有 --evidence");
    if (o.current && (level < 2 || by !== "本人"))
      throw Error("只有本人认可的判断或已核材料才能标现行");
    const id = o.key ? digest(o.key).slice(0, 14) : randomUUID().slice(0, 13);
    const date = new Date().toISOString();
    const title = (o.title || body.split("\n")[0])
      .replace(/^[# ]+/, "")
      .slice(0, 56);
    const meta = {
      id,
      date,
      scope,
      by,
      state: o.current ? "现行" : level === 1 ? "记录" : "待核",
      source: o.source,
      when: o.when,
      evidence: o.evidence,
      replaces: o.replaces,
      visibility: "私有",
    };
    const slug = title.replace(/[^\p{Letter}\p{Number}_-]/gu, "").slice(0, 23);
    const file = join(
      vault,
      dirs[kind],
      today() + " " + slug + " " + id + ".md",
    );
    const text = (o.title ? "# " + title + "\n\n" : "") + body.trim();
    const content = "---\n" + JSON.stringify(meta) + "\n---\n" + text + "\n";
    const docs = records();
    const blocked = excluded(
      [...docs, { ...meta, body: text }],
      restrictions(),
    );
    if (blocked.has(id)) throw Error("记录或引用已停止使用");
    const existing = docs.find((d) => d.id === id);
    if (existing) {
      const prior = JSON.parse(
        readFileSync(existing.path, "utf8").split("\n")[1],
      );
      if (
        existing.body !== text ||
        existing.kind !== kind ||
        Object.keys(meta).some((k) => k !== "date" && prior[k] !== meta[k])
      )
        throw Error("同一请求不能登记不同内容");
      return existing;
    }
    if (o.replaces) {
      const old = get(o.replaces);
      if (
        old.kind !== kind ||
        scope !== old.scope ||
        old.state !== "现行" ||
        !o.current
      )
        throw Error("替代必须同类、同范围且新旧均已确认");
    }
    atomic(file, content);
    return get(id);
  }
  function find(q = "", o = {}) {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    // A request for the portrait should not return every page linking back to it.
    const overview = ["我是谁", "个人画像"].includes(q.trim());
    function matches(d) {
      if (d.kind === "profile") {
        if (overview) return basename(d.path) === profileFiles[0];
        if (!terms.length && !o.kind && !o.all) return false;
      }
      const text = [d.title, d.body, d.when, d.source, d.evidence]
        .join(" ")
        .toLowerCase();
      return terms.every((t) => text.includes(t));
    }
    return list().filter(
      (d) =>
        (o.history || d.state !== "已替代") &&
        (!o.current || d.state === "现行") &&
        (!o.kind || d.kind === o.kind) &&
        (o.all || d.scope === (o.scope || "个人")) &&
        matches(d),
    );
  }
  function summary(d) {
    return [
      d.id,
      new Date(d.date).toLocaleDateString("sv-SE", {
        timeZone: "Asia/Shanghai",
      }),
      d.scope,
      d.by,
      d.state,
      d.title || d.body.slice(0, 42),
    ].join(" · ");
  }
  function link(path) {
    return relative(vault, path)
      .split("/")
      .map((x) =>
        encodeURIComponent(x).replaceAll("(", "%28").replaceAll(")", "%29"),
      )
      .join("/");
  }
  function entry(d) {
    const title = d.title.slice(0, 68).replace(/[\[\]]/g, "");
    return (
      "- [" +
      title +
      "](" +
      link(d.path) +
      ") · " +
      d.scope +
      " · " +
      d.state +
      " · " +
      d.by
    );
  }
  function index() {
    const docs = list();
    const pages = docs
      .filter((d) => d.kind === "profile")
      .sort((a, b) => a.path.localeCompare(b.path));
    const lines = [
      "# " + label + "工作台",
      "",
      "对 AI 说「记一下」留原文，「查 关键词」找记录，「工作库」查看可切换的专门库。",
      "",
      ...(pages.length
        ? [
            "## 核心中枢",
            "",
            ...pages.map(
              (d) =>
                "- [" + basename(d.path, ".md") + "](" + link(d.path) + ")",
            ),
            "",
          ]
        : []),
      "## 现行判断",
      "",
      ...docs.filter((d) => d.state === "现行").map(entry),
      "",
      "## 最近记录",
      "",
      ...docs
        .filter(
          (d) =>
            d.kind !== "profile" && d.state !== "已替代" && d.state !== "现行",
        )
        .slice(0, 10)
        .map(entry),
      "",
      "## 个人空间",
      "",
      "日常想法放随记。复用时再整理方法和判断。重要事实与正式材料保留依据。",
      "",
    ];
    for (const [kind, name] of Object.entries(dirs)) {
      if (kind === "profile" || !existsSync(join(vault, name))) continue;
      const group = docs.filter((d) => d.kind === kind && d.state !== "已替代");
      lines.push(
        "- [" +
          name +
          "](" +
          link(join(vault, name)) +
          "/) · " +
          group.length +
          " 篇",
      );
    }
    lines.push(
      "",
      label === "个人"
        ? "[使用说明](../README.md) · 首页自动生成。编辑后运行 `npm run desk -- home`。"
        : "[本层规则](../AGENTS.md) · 首页自动生成。刷新时带上 --space " +
            label,
      "",
    );
    atomic(join(vault, "首页.md"), lines.join("\n"), true);
    return { vault, count: docs.length };
  }

  return { init, profile, restrict, list, get, add, find, summary, index };
}

export const { init, profile, restrict, list, get, add, find, summary, index } =
  createSpace(vault);
