#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openActionGateway } from "../lib/action-kernel.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(readFileSync(join(root, "config/workbench.json"), "utf8"));

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) positional.push(arg);
    else {
      const name = arg.slice(2);
      const next = argv[index + 1];
      if (next != null && !next.startsWith("--")) {
        options[name] = next;
        index += 1;
      } else options[name] = true;
    }
  }
  return { positional, options };
}

function csv(value) {
  return value ? String(value).split(",").map((item) => item.trim()).filter(Boolean) : [];
}

function common(options) {
  return {
    operationId: options["operation-id"],
    actor: options.actor,
    runId: options["run-id"]
  };
}

function usage() {
  console.log(`Usage:
  npm run action -- init|status|attention|view|compact
  npm run action -- commitment create --title TEXT --done-when TEXT [--project-ref REF] --operation-id ID
  npm run action -- commitment list [--status STATUS]
  npm run action -- commitment <pause|resume|fulfill|cancel> --id ID --revision N --reason TEXT --operation-id ID [--review-at ISO] [--evidence-ref REF]
  npm run action -- commitment erase --id ID --revision N --operation-id ID
  npm run action -- action create --title TEXT [--commitment-id ID | --project-ref REF] --operation-id ID
  npm run action -- action list [--status STATUS] [--commitment-id ID]
  npm run action -- action <wait|ready|done|cancel> --id ID --revision N --reason TEXT --operation-id ID [--waiting-for TEXT --follow-up-at ISO] [--evidence-ref REF]
  npm run action -- action erase --id ID --revision N --operation-id ID
  npm run action -- focus select --action-id ID --role primary|support --reason TEXT --operation-id ID [--fresh-evidence-ref REF]
  npm run action -- intake list [--status pending]
  npm run action -- outbox list [--status pending]
  npm run action -- outbox mark --ids ID,ID --status delivered [--target-ref REF]
  npm run action -- run list [--limit 20]
  npm run action -- experiment record --metric NAME --value N [--note TEXT]
  npm run action -- experiment report`);
}

const { positional, options } = parseArgs(process.argv.slice(2));
const [domain, command] = positional;
const gateway = openActionGateway({
  databasePath: process.env.WORKBENCH_ACTION_DB || join(root, config.actionKernel.database),
  timezone: config.actionKernel.timezone,
  staleCommitmentDays: config.actionKernel.staleCommitmentDays,
  supportFocusLimit: config.actionKernel.dailyFocus.supportLimit,
  maxConsecutiveFocusDaysWithoutFreshEvidence: config.actionKernel.dailyFocus.maxConsecutiveDaysWithoutFreshEvidence
});

try {
  let result;
  if (domain === "init" || domain === "status") result = gateway.status();
  else if (domain === "attention") result = gateway.attention({ at: options.at });
  else if (domain === "view") result = gateway.currentView();
  else if (domain === "compact") result = gateway.compact();
  else if (domain === "commitment" && command === "create") {
    result = gateway.createCommitment({
      ...common(options),
      title: options.title,
      projectRef: options["project-ref"],
      doneWhen: options["done-when"],
      reviewAt: options["review-at"],
      originRefs: csv(options["origin-ref"]),
      decisionRefs: csv(options["decision-ref"]),
      activationScope: options["activation-scope"],
      sensitivity: options.sensitivity
    });
  } else if (domain === "commitment" && command === "list") {
    result = gateway.listCommitments({ status: options.status });
  } else if (domain === "commitment" && command === "erase") {
    result = gateway.eraseCommitment(options.id, { ...common(options), expectedRevision: options.revision });
  } else if (domain === "commitment" && ["pause", "resume", "fulfill", "cancel"].includes(command)) {
    const status = { pause: "paused", resume: "active", fulfill: "fulfilled", cancel: "cancelled" }[command];
    result = gateway.transitionCommitment(options.id, status, {
      ...common(options),
      expectedRevision: options.revision,
      reason: options.reason,
      reviewAt: options["review-at"],
      evidenceRefs: csv(options["evidence-ref"]),
      decisionRefs: csv(options["decision-ref"])
    });
  } else if (domain === "action" && command === "create") {
    result = gateway.createAction({
      ...common(options),
      title: options.title,
      commitmentRef: options["commitment-id"],
      projectRef: options["project-ref"],
      dueAt: options["due-at"],
      deferUntil: options["defer-until"],
      sourceRefs: csv(options["source-ref"]),
      retentionClass: options["retention-class"],
      activationScope: options["activation-scope"],
      sensitivity: options.sensitivity
    });
  } else if (domain === "action" && command === "list") {
    result = gateway.listActions({ status: options.status, commitmentRef: options["commitment-id"] });
  } else if (domain === "action" && command === "erase") {
    result = gateway.eraseAction(options.id, { ...common(options), expectedRevision: options.revision });
  } else if (domain === "action" && ["wait", "ready", "done", "cancel"].includes(command)) {
    const status = { wait: "waiting", ready: "ready", done: "done", cancel: "cancelled" }[command];
    result = gateway.transitionAction(options.id, status, {
      ...common(options),
      expectedRevision: options.revision,
      reason: options.reason,
      waitingFor: options["waiting-for"],
      followUpAt: options["follow-up-at"],
      resultRefs: csv(options["result-ref"]),
      evidenceRefs: csv(options["evidence-ref"])
    });
  } else if (domain === "focus" && command === "select") {
    result = gateway.selectDailyFocus(options["action-id"], {
      ...common(options),
      date: options.date,
      role: options.role,
      reason: options.reason,
      freshEvidenceRef: options["fresh-evidence-ref"]
    });
  } else if (domain === "intake" && command === "list") {
    result = gateway.listIntake({ status: options.status });
  } else if (domain === "outbox" && command === "list") {
    result = gateway.listOutbox({ status: options.status });
  } else if (domain === "outbox" && command === "mark") {
    result = gateway.markOutbox(csv(options.ids), options.status, { error: options.error, targetRef: options["target-ref"] });
  } else if (domain === "run" && command === "list") {
    result = gateway.listRuns({ limit: options.limit });
  } else if (domain === "experiment" && command === "record") {
    result = gateway.recordExperiment({ metric: options.metric, value: options.value, note: options.note, sourceRef: options["source-ref"], observedOn: options.date });
  } else if (domain === "experiment" && command === "report") {
    result = gateway.experimentReport();
  } else {
    usage();
    process.exitCode = domain ? 1 : 0;
  }
  if (result !== undefined) console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(`ERROR ${error.message}`);
  process.exitCode = 1;
} finally {
  gateway.close();
}
