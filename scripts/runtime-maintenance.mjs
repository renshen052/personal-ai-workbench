#!/usr/bin/env node

import { backup, DatabaseSync } from "node:sqlite";
import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openActionGateway } from "../lib/action-kernel.mjs";
import { RecallRuntime } from "../lib/recall-runtime.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(readFileSync(join(root, "config/workbench.json"), "utf8"));
const backupDirectory = join(root, config.actionKernel.backups.directory);
const [command = "backup", ...args] = process.argv.slice(2);

function stamp() {
  return new Date().toISOString().replaceAll(":", "-").replace(".000Z", "Z");
}

function prune(prefix) {
  const files = readdirSync(backupDirectory).filter((name) => name.startsWith(prefix)).sort().reverse();
  for (const file of files.slice(config.actionKernel.backups.retentionCount)) rmSync(join(backupDirectory, file), { force: true });
}

async function createBackups() {
  mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  const timestamp = stamp();
  const actionPath = join(backupDirectory, `action-kernel-${timestamp}.sqlite`);
  const recallPath = join(backupDirectory, `recall-index-${timestamp}.sqlite`);
  const actionDb = new DatabaseSync(join(root, config.actionKernel.database));
  const recallDb = new DatabaseSync(join(root, config.recallRuntime.database));
  try {
    actionDb.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    recallDb.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    await backup(actionDb, actionPath);
    await backup(recallDb, recallPath);
  } finally {
    actionDb.close();
    recallDb.close();
  }
  chmodSync(actionPath, 0o600);
  chmodSync(recallPath, 0o600);
  prune("action-kernel-");
  prune("recall-index-");
  return { action: actionPath, recall: recallPath };
}

function restoreDrill() {
  const action = readdirSync(backupDirectory).filter((name) => name.startsWith("action-kernel-")).sort().at(-1);
  const recall = readdirSync(backupDirectory).filter((name) => name.startsWith("recall-index-")).sort().at(-1);
  if (!action || !recall) throw new Error("Both Action and Recall backups are required for restore drill");
  const drillDirectory = join(backupDirectory, ".restore-drill");
  rmSync(drillDirectory, { recursive: true, force: true });
  mkdirSync(drillDirectory, { recursive: true, mode: 0o700 });
  const actionCopy = join(drillDirectory, "action.sqlite");
  const recallCopy = join(drillDirectory, "recall.sqlite");
  copyFileSync(join(backupDirectory, action), actionCopy);
  copyFileSync(join(backupDirectory, recall), recallCopy);
  const gateway = openActionGateway({ databasePath: actionCopy, timezone: config.actionKernel.timezone });
  const runtime = new RecallRuntime({ databasePath: recallCopy });
  try {
    return { action: gateway.status(), recall: runtime.status(), sourceBackups: { action, recall } };
  } finally {
    gateway.close();
    runtime.close();
    rmSync(drillDirectory, { recursive: true, force: true });
  }
}

function purgeBackups() {
  mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  const files = readdirSync(backupDirectory).filter((name) => name.endsWith(".sqlite"));
  for (const file of files) rmSync(join(backupDirectory, file), { force: true });
  return { purged: files.length };
}

try {
  let result;
  if (command === "backup") result = await createBackups();
  else if (command === "restore-drill") result = restoreDrill();
  else if (command === "purge-backups") result = purgeBackups();
  else if (command === "erase-action") {
    const [reference, revision, operationId] = args;
    if (!reference || !revision || !operationId) throw new Error("erase-action requires: ACTION_ID REVISION OPERATION_ID");
    const gateway = openActionGateway({ databasePath: join(root, config.actionKernel.database), timezone: config.actionKernel.timezone });
    try { result = { erased: gateway.eraseAction(reference, { expectedRevision: revision, operationId }), backups: purgeBackups() }; gateway.compact(); }
    finally { gateway.close(); }
  } else if (command === "erase-commitment") {
    const [reference, revision, operationId] = args;
    if (!reference || !revision || !operationId) throw new Error("erase-commitment requires: COMMITMENT_ID REVISION OPERATION_ID");
    const gateway = openActionGateway({ databasePath: join(root, config.actionKernel.database), timezone: config.actionKernel.timezone });
    try { result = { erased: gateway.eraseCommitment(reference, { expectedRevision: revision, operationId }), backups: purgeBackups() }; gateway.compact(); }
    finally { gateway.close(); }
  } else throw new Error("Usage: runtime-maintenance.mjs <backup|restore-drill|purge-backups|erase-action ACTION_ID REVISION OPERATION_ID|erase-commitment COMMITMENT_ID REVISION OPERATION_ID>");
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(`ERROR ${error.message}`);
  process.exitCode = 1;
}
