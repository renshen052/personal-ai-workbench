import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { get, root } from "../lib/local-space.mjs";
import { runYuque, yuqueUrl } from "../lib/yuque-command.mjs";

function readConfig() {
  const path = join(root, ".local/yuque.json");
  return JSON.parse(readFileSync(path, "utf8"));
}

export function syncSelected(argv, run, config = readConfig()) {
  run ??= (args) => runYuque(root, config.yuque.adapter, args);
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { apply: { type: "boolean" } },
  });
  const [id, key, docId] = positionals;
  if (
    positionals.length !== 3 ||
    !/^\d+$/.test(docId) ||
    !Number.isSafeInteger(+docId) ||
    +docId <= 0
  )
    throw Error("请指定记录 ID、书库键和现有文档数字 ID");
  const book = config.yuque.books[key];
  if (!book || book.visibility !== "private" || book.writePolicy !== "append")
    throw Error("仅可追加到已登记的私有书库");
  if (!config.owner?.yuqueLogin || !book.slug || !Number.isSafeInteger(book.id))
    throw Error("请核对本机语雀配置");
  const record = get(id);
  if (record.state === "已替代" || !record.body)
    throw Error("不能同步旧版或空记录");
  const plan = {
    id,
    hash: record.hash,
    book: book.name,
    docId,
    mode: "追加正文",
    preview: record.body.slice(0, 160),
  };
  if (!values.apply) return { ...plan, dryRun: true };
  const auth = run(["doctor"]);
  if (auth.user?.login !== config.owner.yuqueLogin) throw Error("语雀账号不符");
  const live = run(["book", "--book-id", String(book.id)]);
  const target = live.data ?? live;
  if (target.public !== 0 || target.id !== book.id || target.slug !== book.slug)
    throw Error("无法确认私有书库");
  const dest = ["--book-id", String(book.id), "--id", docId];
  const { data: doc } = run(["doc", ...dest]);
  if (doc?.book_id !== book.id || doc.id !== +docId || doc.public !== 0)
    throw Error("请核对私有文档和所属书库");
  const dir = mkdtempSync(join(tmpdir(), "workbench-sync-"));
  try {
    const path = join(dir, "body.md");
    writeFileSync(path, record.body, { mode: 0o600 });
    const args = [
      "append-doc-content",
      ...dest,
      "--private-only",
      "--text-file",
      path,
      "--markdown",
      "--idempotency-key",
      "desk-" + id + "-" + record.hash,
    ];
    const preview = run(args);
    if (
      !preview.dryRun ||
      !preview.plan?.idempotencyMarker ||
      get(id).hash !== record.hash
    )
      throw Error("请重新核对同步内容");
    const result = run([...args, "--apply", "--yes"]);
    const saved = result.data ?? result;
    if (
      saved.id !== doc.id ||
      !["appended", "already-present"].includes(saved.status)
    )
      throw Error("写入结果未知，请回读后再操作");
    const { data: check } = run(["doc", ...dest]);
    if (
      check?.id !== doc.id ||
      !(check.content || check.body_asl || "").includes(
        preview.plan.idempotencyMarker,
      )
    )
      throw Error("同步回读失败，请核对目标文档");
    return {
      id,
      status: saved.status,
      url: yuqueUrl(config, book, check.slug),
    };
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    console.log(JSON.stringify(syncSelected(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
