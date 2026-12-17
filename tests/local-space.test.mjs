import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const space = mkdtempSync(join(tmpdir(), "desk-test-"));
process.env.WORKBENCH_SPACE = space;
after(() => rmSync(space, { recursive: true, force: true }));
const { add, find, get, index, dirs, root } =
  await import("../lib/local-space.mjs");
const { syncSelected: sync } = await import("../scripts/sync-selected.mjs");
const sample = JSON.parse(
  readFileSync(join(root, "examples/yuque.example.json"), "utf8"),
);
const syncSelected = (args, run = () => assert.fail()) =>
  sync(args, run, sample);
const cli = (...args) =>
  JSON.parse(
    execFileSync(process.execPath, [join(root, "scripts/desk.mjs"), ...args], {
      encoding: "utf8",
    }),
  );
const proof = { source: "本人原话", when: "个人整理", current: true };

test("capture remains free-form, scopes are isolated and idempotency preserves author", () => {
  const raw = "先留原文\n---\n保留分隔线";
  const input = { key: "capture" };
  const note = add("note", raw, input);
  assert.equal(add("note", raw, input).id, note.id);
  assert.throws(() => add("note", raw, { ...input, by: "AI" }), /同一请求/);
  assert.equal(note.title, "先留原文");
  add("note", "先留原文", { scope: "职业" });
  assert.equal(find("先留原文").length, 1);
  assert.equal(find("先留原文", { scope: "职业" }).length, 1);
  assert.equal(find("先留原文", { all: true }).length, 2);
  writeFileSync(join(space, dirs.note, "手写笔记.md"), "这是手写");
  assert.equal(find("手写")[0].by, "未知");
  index();
  assert.match(readFileSync(join(space, "首页.md"), "utf8"), /先留原文/);
});
test("higher levels require provenance, evidence and explicit owner acceptance", () => {
  for (const kind of ["method", "mind", "decision", "ai"])
    assert.throws(() => add(kind, "测试"), /依据/);
  for (const by of ["AI", "外部", "未知"])
    assert.throws(() => add("method", "方法", { ...proof, by }), /本人/);
  for (const kind of ["output", "fact"]) {
    assert.throws(() => add(kind, "成果", proof), /evidence/);
    assert.equal(add(kind, "成果", { ...proof, evidence: "原件 ID" }).level, 3);
  }
});
test("revision is scoped, repeatable, and keeps impact and history available", () => {
  const old = cli(
    "add",
    "decision",
    "测试判断旧",
    "--source",
    "本人",
    "--when",
    "本机",
    "--current",
  );
  const opts = { ...proof, replaces: old.id, key: "new" };
  assert.throws(
    () => add("decision", "测试判断新", { ...opts, scope: "职业" }),
    /同范围/,
  );
  const next = add("decision", "测试判断新", opts);
  assert.equal(add("decision", "测试判断新", opts).id, next.id);
  assert.equal(get(old.id).state, "已替代");
  assert.equal(find("测试判断", { current: true })[0].id, next.id);
  assert.equal(find("测试判断", { history: true }).length, 2);
  assert.equal(cli("impact", old.id).length, 1);
  assert.throws(() => syncSelected([old.id, "personalWorkbench", "5"]), /旧版/);
});
test("selected sync previews offline and refuses public, log, wrong book and shared docs", () => {
  const record = add("note", "测试私有");
  const args = [record.id, "personalWorkbench", "5"];
  assert.equal(syncSelected(args, () => assert.fail()).dryRun, true);
  for (const key of ["method", "log", "projectsArchive", "missing"])
    assert.throws(() => syncSelected([record.id, key, "5"]), /私有/);
  const run = ([cmd]) =>
    ({
      doctor: { user: { login: "sample-user" } },
      book: { id: 101, slug: "demo-book", public: 0 },
      doc: { data: { id: 5, book_id: 0, public: 0 } },
    })[cmd];
  for (const doc of [
    { id: 5, book_id: 0, public: 0 },
    { id: 5, book_id: 101, public: 1 },
  ])
    assert.throws(
      () =>
        syncSelected([...args, "--apply"], (a) =>
          a[0] === "doc" ? { data: doc } : run(a),
        ),
      /私有文档/,
    );
});
test("sync appends only body, checks marker, cleans temporary files and reuses key", () => {
  const record = add("note", "测试写入");
  const args = [record.id, "personalWorkbench", "6", "--apply"];
  const book = { id: 101, slug: "demo-book", public: 0 };
  let path,
    key,
    marker = "";
  function run(a) {
    if (a[0] === "doctor") return { user: { login: "sample-user" } };
    if (a[0] === "book") return { data: book };
    if (a[0] === "doc")
      return {
        data: {
          id: 6,
          book_id: book.id,
          public: 0,
          slug: "example",
          content: marker,
        },
      };
    assert.equal(a[0], "append-doc-content");
    assert.ok(a.includes("--private-only"));
    path = a[a.indexOf("--text-file") + 1];
    assert.equal(readFileSync(path, "utf8"), record.body);
    const k = a[a.indexOf("--idempotency-key") + 1];
    if (key) assert.equal(k, key);
    key = k;
    if (!a.includes("--apply"))
      return { dryRun: true, plan: { idempotencyMarker: "block-id" } };
    const status = marker ? "already-present" : "appended";
    marker = "block-id";
    return { id: 6, status };
  }
  assert.equal(syncSelected(args, run).status, "appended");
  assert.equal(existsSync(path), false);
  assert.equal(syncSelected(args, run).status, "already-present");
  assert.equal(existsSync(path), false);
});

test("停止使用会排除原件和多级显式引用，保留原文件，重试不复活", () => {
  const note = add("note", "不再使用的素材", { key: "hide" });
  const method = add("method", "基于该素材的方法", {
    ...proof,
    source: note.id,
  });
  const output = add("output", "从方法形成的作品", {
    ...proof,
    evidence: method.id,
  });
  assert.equal(cli("restrict", note.id).restrictedCount, 3);
  assert.ok(existsSync(note.path));
  for (const d of [note, method, output]) {
    assert.throws(() => get(d.id));
    assert.deepEqual(find(d.body, { history: true, all: true }), []);
    assert.ok(!readFileSync(join(space, "首页.md"), "utf8").includes(d.body));
  }
  assert.throws(
    () => add("note", "不再使用的素材", { key: "hide" }),
    /停止使用/,
  );
  assert.throws(() => add("note", "误用 " + note.id), /停止使用/);
});
