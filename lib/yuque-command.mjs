import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

export function runYuque(root, adapter, args, { maxBuffer = 64 * 1024 * 1024 } = {}) {
  const result = spawnSync(process.execPath, [resolve(root, adapter), ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || `Yuque command failed: ${args[0]}`);
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`Yuque command returned invalid JSON (${args[0]}): ${error.message}`);
  }
}

export function yuqueUrl(config, book, slug) {
  return `${config.yuque.baseUrl}/${config.owner.yuqueLogin}/${book.slug}/${slug}`;
}
