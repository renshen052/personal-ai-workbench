import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { renderCcConnectProject } from "../lib/cc-connect-workbench.mjs";
const { remoteAccess } = JSON.parse(
  readFileSync(new URL("../config/workbench.json", import.meta.url)),
);
const account = {
  owner: "sample@im.wechat",
  token: "sample",
  bot: "bot",
  baseUrl: "https://ilinkai.weixin.qq.com",
};
const input = {
  remoteAccess,
  workDir: "/test",
  account,
  dataDir: "/tmp/example",
  cmd: "codex",
};
test("CC Connect uses native Weixin and Codex with owner-only session", () => {
  const toml = renderCcConnectProject(input);
  for (const expected of [
    'type = "weixin"',
    'type = "codex"',
    'backend = "app_server"',
    'mode = "auto-edit"',
    'admin_from = "sample@im.wechat"',
    'allow_from = "sample@im.wechat"',
    "filter_external_sessions = true",
  ])
    assert.ok(toml.includes(expected));
  for (const command of ["mode", "shell", "dir", "upgrade", "cron"])
    assert.ok(remoteAccess.ccConnect.disabledCommands.includes(command));
  assert.doesNotMatch(toml, /yolo|feishu/i);
});
test("CC Connect rejects wildcard, fake endpoint and unrestricted mode", () => {
  for (const fields of [
    { owner: "*" },
    { token: "" },
    { baseUrl: "https://weixin.qq.com.other.invalid" },
  ])
    assert.throws(() =>
      renderCcConnectProject({ ...input, account: { ...account, ...fields } }),
    );
  assert.throws(() =>
    renderCcConnectProject({
      ...input,
      remoteAccess: {
        ...remoteAccess,
        ccConnect: { ...remoteAccess.ccConnect, mode: "yolo" },
      },
    }),
  );
});
