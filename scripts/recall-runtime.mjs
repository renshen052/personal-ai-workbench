#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RecallRuntime } from "../lib/recall-runtime.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(readFileSync(join(root, "config/workbench.json"), "utf8"));

function parse(argv) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) positional.push(arg);
    else {
      const value = argv[index + 1];
      if (value != null && !value.startsWith("--")) {
        options[arg.slice(2)] = value;
        index += 1;
      } else options[arg.slice(2)] = true;
    }
  }
  return { positional, options };
}

function readJsonl(path) {
  return readFileSync(path, "utf8").split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    try { return JSON.parse(line); }
    catch (error) { throw new Error(`${path}:${index + 1}: ${error.message}`); }
  });
}

const { positional, options } = parse(process.argv.slice(2));
const [command = "status", ...queryParts] = positional;
const runtime = new RecallRuntime({ databasePath: process.env.WORKBENCH_RECALL_DB || join(root, config.recallRuntime.database) });

try {
  let result;
  if (command === "init" || command === "status") result = runtime.status();
  else if (command === "compact") result = runtime.compact();
  else if (command === "index-jsonl") {
    if (!options.file) throw new Error("--file is required");
    result = runtime.index(readJsonl(resolve(options.file)));
  } else if (command === "search") {
    const query = options.query || queryParts.join(" ");
    result = runtime.search(query, {
      projectSource: options.project || "",
      limit: options.limit,
      includeSuperseded: !!options.history,
      proactive: !!options.proactive,
      maxSensitivity: options.sensitivity ?? "private"
    });
  } else if (command === "remove") {
    result = runtime.remove(options["source-type"], options["source-id"], { tombstone: !options["no-tombstone"], reason: options.reason });
  } else if (command === "restore-source") {
    result = runtime.restoreSource(options["source-type"], options["source-id"]);
  } else {
    throw new Error("Usage: npm run recall -- <status|init|compact|index-jsonl --file PATH|search --query TEXT|remove --source-type TYPE --source-id ID|restore-source ...>");
  }
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(`ERROR ${error.message}`);
  process.exitCode = 1;
} finally {
  runtime.close();
}
