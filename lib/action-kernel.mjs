import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const COMMITMENT_TRANSITIONS = {
  active: new Set(["paused", "fulfilled", "cancelled"]),
  paused: new Set(["active", "cancelled"]),
  fulfilled: new Set(),
  cancelled: new Set()
};

const ACTION_TRANSITIONS = {
  ready: new Set(["waiting", "done", "cancelled"]),
  waiting: new Set(["ready", "done", "cancelled"]),
  done: new Set(),
  cancelled: new Set()
};

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}

function requestHash(value) {
  return createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
}

function json(value) {
  return JSON.stringify(value ?? []);
}

function parseJson(value, fallback = []) {
  if (value == null || value === "") return fallback;
  return JSON.parse(value);
}

function nowIso(clock) {
  return clock().toISOString();
}

function assertText(value, name) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
}

function optionalText(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function refs(value) {
  if (value == null) return [];
  const values = Array.isArray(value) ? value : [value];
  return [...new Set(values.map((item) => assertText(item, "reference")))];
}

function assertIso(value, name) {
  if (value == null || value === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`${name} must be an ISO date/time`);
  return date.toISOString();
}

function localDate(date, timezone) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

function nextLocalDateBoundary(date, timezone) {
  const current = localDate(date, timezone);
  let low = date.getTime();
  let high = low + 36 * 60 * 60 * 1000;
  while (localDate(new Date(high), timezone) === current) high += 12 * 60 * 60 * 1000;
  while (high - low > 1000) {
    const middle = Math.floor((low + high) / 2);
    if (localDate(new Date(middle), timezone) === current) low = middle;
    else high = middle;
  }
  return new Date(high).toISOString();
}

function previousDateString(value) {
  const date = new Date(`${value}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function hydrateCommitment(row) {
  if (!row) return null;
  return {
    ...row,
    origin_refs: parseJson(row.origin_refs),
    decision_refs: parseJson(row.decision_refs),
    result_refs: parseJson(row.result_refs)
  };
}

function hydrateAction(row) {
  if (!row) return null;
  return {
    ...row,
    source_refs: parseJson(row.source_refs),
    result_refs: parseJson(row.result_refs),
    completion_evidence_refs: parseJson(row.completion_evidence_refs)
  };
}

function hydrateIntake(row) {
  if (!row) return null;
  return { ...row, result_refs: parseJson(row.result_refs) };
}

const SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS id_sequences (
  kind TEXT NOT NULL,
  local_date TEXT NOT NULL,
  value INTEGER NOT NULL,
  PRIMARY KEY (kind, local_date)
);

CREATE TABLE IF NOT EXISTS commitments (
  id TEXT PRIMARY KEY,
  human_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  project_ref TEXT,
  done_when TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','paused','fulfilled','cancelled')),
  review_at TEXT,
  last_confirmed_at TEXT NOT NULL,
  origin_refs TEXT NOT NULL DEFAULT '[]',
  decision_refs TEXT NOT NULL DEFAULT '[]',
  result_refs TEXT NOT NULL DEFAULT '[]',
  activation_scope TEXT NOT NULL CHECK (activation_scope IN ('explicit_only','current_project','scheduled','global_attention')),
  sensitivity TEXT NOT NULL CHECK (sensitivity IN ('private','restricted','shareable')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX IF NOT EXISTS one_active_commitment_per_project
ON commitments(project_ref) WHERE project_ref IS NOT NULL AND status = 'active';

CREATE TABLE IF NOT EXISTS actions (
  id TEXT PRIMARY KEY,
  human_id TEXT NOT NULL UNIQUE,
  commitment_id TEXT REFERENCES commitments(id),
  project_ref TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ready','waiting','done','cancelled')),
  due_at TEXT,
  defer_until TEXT,
  waiting_for TEXT,
  follow_up_at TEXT,
  source_refs TEXT NOT NULL DEFAULT '[]',
  result_refs TEXT NOT NULL DEFAULT '[]',
  completion_evidence_refs TEXT NOT NULL DEFAULT '[]',
  retention_class TEXT NOT NULL CHECK (retention_class IN ('ephemeral','project')),
  activation_scope TEXT NOT NULL CHECK (activation_scope IN ('explicit_only','current_project','scheduled','global_attention')),
  sensitivity TEXT NOT NULL CHECK (sensitivity IN ('private','restricted','shareable')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  CHECK (commitment_id IS NULL OR project_ref IS NULL),
  CHECK (defer_until IS NULL OR due_at IS NULL OR defer_until <= due_at),
  CHECK (status != 'waiting' OR (waiting_for IS NOT NULL AND follow_up_at IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS action_events (
  event_id TEXT PRIMARY KEY,
  aggregate_type TEXT NOT NULL CHECK (aggregate_type IN ('commitment','action')),
  aggregate_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT,
  occurred_at TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT,
  source_ref TEXT,
  operation_id TEXT NOT NULL UNIQUE,
  run_id TEXT,
  payload TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS operations (
  operation_id TEXT PRIMARY KEY,
  operation_type TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_focus (
  date TEXT NOT NULL,
  action_id TEXT NOT NULL REFERENCES actions(id),
  role TEXT NOT NULL CHECK (role IN ('primary','support')),
  selected_at TEXT NOT NULL,
  selected_by TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY (date, action_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS one_primary_focus_per_day
ON daily_focus(date) WHERE role = 'primary';

CREATE TABLE IF NOT EXISTS intake_receipts (
  receipt_id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','processed','ignored','quarantined','failed')),
  result_refs TEXT NOT NULL DEFAULT '[]',
  processed_at TEXT,
  run_id TEXT,
  operation_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT,
  UNIQUE (source_type, source_id, source_hash)
);

CREATE TABLE IF NOT EXISTS outbox (
  outbox_id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  projection_type TEXT NOT NULL,
  target_ref TEXT,
  payload_ref TEXT NOT NULL,
  projection_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','processing','delivered','failed','dead')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (operation_id, projection_type)
);

CREATE TABLE IF NOT EXISTS system_runs (
  run_id TEXT PRIMARY KEY,
  skill TEXT NOT NULL,
  trigger TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','partial')),
  error_class TEXT,
  verification_status TEXT
);

CREATE TABLE IF NOT EXISTS erasure_tombstones (
  tombstone_id TEXT PRIMARY KEY,
  aggregate_type TEXT NOT NULL CHECK (aggregate_type IN ('commitment','action','intake')),
  aggregate_id TEXT NOT NULL,
  source_ref TEXT,
  erased_at TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  UNIQUE (aggregate_type, aggregate_id, source_ref)
);

CREATE TABLE IF NOT EXISTS experiment_observations (
  observation_id TEXT PRIMARY KEY,
  observed_on TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('maintenance_minutes','resume_minutes','attention_accepted','attention_corrected','waiting_missed','duplicate_action','cancelled_revived','stage_result')),
  value REAL NOT NULL,
  note TEXT,
  source_ref TEXT,
  recorded_at TEXT NOT NULL
);

INSERT OR IGNORE INTO schema_migrations(version, applied_at)
VALUES (1, CURRENT_TIMESTAMP);
INSERT OR IGNORE INTO schema_migrations(version, applied_at)
VALUES (2, CURRENT_TIMESTAMP);
`;

export class ActionGateway {
  constructor({ databasePath, timezone = "Asia/Shanghai", clock = () => new Date(), staleCommitmentDays = 14, supportFocusLimit = 2, maxConsecutiveFocusDaysWithoutFreshEvidence = 2 } = {}) {
    if (!databasePath) throw new Error("databasePath is required");
    this.databasePath = resolve(databasePath);
    this.timezone = timezone;
    this.clock = clock;
    this.staleCommitmentDays = staleCommitmentDays;
    this.supportFocusLimit = supportFocusLimit;
    this.maxConsecutiveFocusDaysWithoutFreshEvidence = maxConsecutiveFocusDaysWithoutFreshEvidence;
    mkdirSync(dirname(this.databasePath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(this.databasePath);
    this.db.exec(SCHEMA);
    chmodSync(this.databasePath, 0o600);
  }

  close() {
    this.db.close();
  }

  transaction(callback) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = callback();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  nextHumanId(kind) {
    const date = localDate(this.clock(), this.timezone).replaceAll("-", "");
    const row = this.db.prepare(`
      INSERT INTO id_sequences(kind, local_date, value) VALUES (?, ?, 1)
      ON CONFLICT(kind, local_date) DO UPDATE SET value = value + 1
      RETURNING value
    `).get(kind, date);
    return `${kind === "commitment" ? "C" : "A"}-${date}-${String(row.value).padStart(3, "0")}`;
  }

  resolveCommitment(reference) {
    return hydrateCommitment(this.db.prepare("SELECT * FROM commitments WHERE id = ? OR human_id = ?").get(reference, reference));
  }

  resolveAction(reference) {
    return hydrateAction(this.db.prepare("SELECT * FROM actions WHERE id = ? OR human_id = ?").get(reference, reference));
  }

  runOperation({ operationId, operationType, aggregateType, input, mutate }) {
    assertText(operationId, "operationId");
    const hash = requestHash(input);
    return this.transaction(() => {
      const previous = this.db.prepare("SELECT * FROM operations WHERE operation_id = ?").get(operationId);
      if (previous) {
        if (previous.request_hash !== hash || previous.operation_type !== operationType) {
          throw new Error(`operationId ${operationId} was already used for a different request`);
        }
        return JSON.parse(previous.response_json);
      }
      const outcome = mutate();
      const timestamp = nowIso(this.clock);
      this.db.prepare(`
        INSERT INTO operations(operation_id, operation_type, request_hash, aggregate_type, aggregate_id, response_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(operationId, operationType, hash, aggregateType, outcome.aggregateId, JSON.stringify(outcome.response), timestamp);
      return outcome.response;
    });
  }

  writeEvent({ aggregateType, aggregateId, eventType, fromState = null, toState = null, actor, reason = null, sourceRef = null, operationId, runId = null, payload = {}, projectionVersion = 1 }) {
    const eventId = randomUUID();
    const timestamp = nowIso(this.clock);
    this.db.prepare(`
      INSERT INTO action_events(event_id, aggregate_type, aggregate_id, event_type, from_state, to_state, occurred_at, actor, reason, source_ref, operation_id, run_id, payload)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(eventId, aggregateType, aggregateId, eventType, fromState, toState, timestamp, actor, reason, sourceRef, operationId, runId, JSON.stringify(payload));
    this.db.prepare(`
      INSERT INTO outbox(outbox_id, operation_id, projection_type, target_ref, payload_ref, projection_version, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(randomUUID(), operationId, aggregateType, null, eventId, projectionVersion, timestamp, timestamp);
    return eventId;
  }

  createCommitment(input) {
    const normalized = {
      title: assertText(input.title, "title"),
      projectRef: optionalText(input.projectRef),
      doneWhen: assertText(input.doneWhen, "doneWhen"),
      reviewAt: assertIso(input.reviewAt, "reviewAt"),
      originRefs: refs(input.originRefs),
      decisionRefs: refs(input.decisionRefs),
      activationScope: input.activationScope ?? "current_project",
      sensitivity: input.sensitivity ?? "private",
      actor: assertText(input.actor ?? "owner", "actor"),
      operationId: assertText(input.operationId, "operationId"),
      runId: optionalText(input.runId)
    };
    return this.runOperation({
      operationId: normalized.operationId,
      operationType: "commitment.create",
      aggregateType: "commitment",
      input: normalized,
      mutate: () => {
        const id = randomUUID();
        const humanId = this.nextHumanId("commitment");
        const timestamp = nowIso(this.clock);
        this.db.prepare(`
          INSERT INTO commitments(id, human_id, title, project_ref, done_when, status, review_at, last_confirmed_at, origin_refs, decision_refs, activation_scope, sensitivity, created_at, updated_at, created_by, updated_by)
          VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, humanId, normalized.title, normalized.projectRef, normalized.doneWhen, normalized.reviewAt, timestamp, json(normalized.originRefs), json(normalized.decisionRefs), normalized.activationScope, normalized.sensitivity, timestamp, timestamp, normalized.actor, normalized.actor);
        this.writeEvent({ aggregateType: "commitment", aggregateId: id, eventType: "commitment_created", toState: "active", actor: normalized.actor, sourceRef: normalized.originRefs[0], operationId: normalized.operationId, runId: normalized.runId });
        return { aggregateId: id, response: this.resolveCommitment(id) };
      }
    });
  }

  transitionCommitment(reference, targetStatus, input) {
    const normalized = {
      reference: assertText(reference, "commitment reference"),
      targetStatus: assertText(targetStatus, "targetStatus"),
      reason: assertText(input.reason, "reason"),
      reviewAt: assertIso(input.reviewAt, "reviewAt"),
      evidenceRefs: refs(input.evidenceRefs),
      decisionRefs: refs(input.decisionRefs),
      expectedRevision: Number(input.expectedRevision),
      actor: assertText(input.actor ?? "owner", "actor"),
      operationId: assertText(input.operationId, "operationId"),
      runId: optionalText(input.runId)
    };
    if (!Number.isInteger(normalized.expectedRevision) || normalized.expectedRevision < 1) throw new Error("expectedRevision must be a positive integer");
    if (targetStatus === "paused" && !normalized.reviewAt) throw new Error("paused Commitment requires reviewAt");
    if (targetStatus === "fulfilled" && normalized.evidenceRefs.length === 0) throw new Error("fulfilled Commitment requires evidenceRefs");
    return this.runOperation({
      operationId: normalized.operationId,
      operationType: `commitment.${targetStatus}`,
      aggregateType: "commitment",
      input: normalized,
      mutate: () => {
        const current = this.resolveCommitment(reference);
        if (!current) throw new Error(`Commitment not found: ${reference}`);
        if (!COMMITMENT_TRANSITIONS[current.status]?.has(targetStatus)) throw new Error(`Invalid Commitment transition: ${current.status} -> ${targetStatus}`);
        const timestamp = nowIso(this.clock);
        const resultRefs = [...new Set([...current.result_refs, ...normalized.evidenceRefs])];
        const decisionRefs = [...new Set([...current.decision_refs, ...normalized.decisionRefs])];
        const result = this.db.prepare(`
          UPDATE commitments
          SET status = ?, review_at = ?, last_confirmed_at = ?, result_refs = ?, decision_refs = ?, updated_at = ?, updated_by = ?, revision = revision + 1
          WHERE id = ? AND revision = ?
        `).run(targetStatus, targetStatus === "paused" ? normalized.reviewAt : null, timestamp, json(resultRefs), json(decisionRefs), timestamp, normalized.actor, current.id, normalized.expectedRevision);
        if (result.changes !== 1) throw new Error(`Commitment revision conflict: expected ${normalized.expectedRevision}`);
        this.writeEvent({ aggregateType: "commitment", aggregateId: current.id, eventType: `commitment_${targetStatus}`, fromState: current.status, toState: targetStatus, actor: normalized.actor, reason: normalized.reason, sourceRef: normalized.decisionRefs[0] ?? normalized.evidenceRefs[0], operationId: normalized.operationId, runId: normalized.runId, projectionVersion: normalized.expectedRevision + 1 });
        return { aggregateId: current.id, response: this.resolveCommitment(current.id) };
      }
    });
  }

  createAction(input) {
    const normalized = {
      title: assertText(input.title, "title"),
      commitmentRef: optionalText(input.commitmentRef),
      projectRef: optionalText(input.projectRef),
      dueAt: assertIso(input.dueAt, "dueAt"),
      deferUntil: assertIso(input.deferUntil, "deferUntil"),
      sourceRefs: refs(input.sourceRefs),
      retentionClass: input.retentionClass ?? "project",
      activationScope: input.activationScope ?? "current_project",
      sensitivity: input.sensitivity ?? "private",
      actor: assertText(input.actor ?? "owner", "actor"),
      operationId: assertText(input.operationId, "operationId"),
      runId: optionalText(input.runId)
    };
    if (normalized.dueAt && normalized.deferUntil && normalized.deferUntil > normalized.dueAt) throw new Error("deferUntil must not be later than dueAt");
    return this.runOperation({
      operationId: normalized.operationId,
      operationType: "action.create",
      aggregateType: "action",
      input: normalized,
      mutate: () => {
        let commitment = null;
        if (normalized.commitmentRef) {
          commitment = this.resolveCommitment(normalized.commitmentRef);
          if (!commitment) throw new Error(`Commitment not found: ${normalized.commitmentRef}`);
          if (commitment.status !== "active") throw new Error("Actions can only be added to an active Commitment");
          if (normalized.projectRef && normalized.projectRef !== commitment.project_ref) throw new Error("Action projectRef conflicts with its Commitment");
        }
        const id = randomUUID();
        const humanId = this.nextHumanId("action");
        const timestamp = nowIso(this.clock);
        this.db.prepare(`
          INSERT INTO actions(id, human_id, commitment_id, project_ref, title, status, due_at, defer_until, source_refs, retention_class, activation_scope, sensitivity, created_at, updated_at, created_by, updated_by)
          VALUES (?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, humanId, commitment?.id ?? null, commitment ? null : normalized.projectRef, normalized.title, normalized.dueAt, normalized.deferUntil, json(normalized.sourceRefs), normalized.retentionClass, normalized.activationScope, normalized.sensitivity, timestamp, timestamp, normalized.actor, normalized.actor);
        this.writeEvent({ aggregateType: "action", aggregateId: id, eventType: "action_created", toState: "ready", actor: normalized.actor, sourceRef: normalized.sourceRefs[0], operationId: normalized.operationId, runId: normalized.runId });
        return { aggregateId: id, response: this.resolveAction(id) };
      }
    });
  }

  transitionAction(reference, targetStatus, input) {
    const normalized = {
      reference: assertText(reference, "action reference"),
      targetStatus: assertText(targetStatus, "targetStatus"),
      reason: assertText(input.reason, "reason"),
      waitingFor: optionalText(input.waitingFor),
      followUpAt: assertIso(input.followUpAt, "followUpAt"),
      resultRefs: refs(input.resultRefs),
      evidenceRefs: refs(input.evidenceRefs),
      expectedRevision: Number(input.expectedRevision),
      actor: assertText(input.actor ?? "owner", "actor"),
      operationId: assertText(input.operationId, "operationId"),
      runId: optionalText(input.runId)
    };
    if (!Number.isInteger(normalized.expectedRevision) || normalized.expectedRevision < 1) throw new Error("expectedRevision must be a positive integer");
    if (targetStatus === "waiting" && (!normalized.waitingFor || !normalized.followUpAt)) throw new Error("waiting Action requires waitingFor and followUpAt");
    if (targetStatus === "done" && normalized.evidenceRefs.length === 0) throw new Error("done Action requires evidenceRefs");
    return this.runOperation({
      operationId: normalized.operationId,
      operationType: `action.${targetStatus}`,
      aggregateType: "action",
      input: normalized,
      mutate: () => {
        const current = this.resolveAction(reference);
        if (!current) throw new Error(`Action not found: ${reference}`);
        if (!ACTION_TRANSITIONS[current.status]?.has(targetStatus)) throw new Error(`Invalid Action transition: ${current.status} -> ${targetStatus}`);
        const timestamp = nowIso(this.clock);
        const resultRefs = [...new Set([...current.result_refs, ...normalized.resultRefs])];
        const evidenceRefs = [...new Set([...current.completion_evidence_refs, ...normalized.evidenceRefs])];
        const result = this.db.prepare(`
          UPDATE actions
          SET status = ?, waiting_for = ?, follow_up_at = ?, result_refs = ?, completion_evidence_refs = ?, updated_at = ?, updated_by = ?, revision = revision + 1
          WHERE id = ? AND revision = ?
        `).run(targetStatus, targetStatus === "waiting" ? normalized.waitingFor : null, targetStatus === "waiting" ? normalized.followUpAt : null, json(resultRefs), json(evidenceRefs), timestamp, normalized.actor, current.id, normalized.expectedRevision);
        if (result.changes !== 1) throw new Error(`Action revision conflict: expected ${normalized.expectedRevision}`);
        this.writeEvent({ aggregateType: "action", aggregateId: current.id, eventType: `action_${targetStatus}`, fromState: current.status, toState: targetStatus, actor: normalized.actor, reason: normalized.reason, sourceRef: normalized.evidenceRefs[0] ?? normalized.resultRefs[0], operationId: normalized.operationId, runId: normalized.runId, projectionVersion: normalized.expectedRevision + 1 });
        return { aggregateId: current.id, response: this.resolveAction(current.id) };
      }
    });
  }

  selectDailyFocus(reference, input) {
    const normalized = {
      reference: assertText(reference, "action reference"),
      date: input.date ?? localDate(this.clock(), this.timezone),
      role: input.role ?? "support",
      reason: assertText(input.reason, "reason"),
      actor: assertText(input.actor ?? "owner", "actor"),
      operationId: assertText(input.operationId, "operationId"),
      freshEvidenceRef: optionalText(input.freshEvidenceRef)
    };
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(normalized.date)) throw new Error("date must be YYYY-MM-DD");
    if (!["primary", "support"].includes(normalized.role)) throw new Error("role must be primary or support");
    return this.runOperation({
      operationId: normalized.operationId,
      operationType: "daily-focus.select",
      aggregateType: "action",
      input: normalized,
      mutate: () => {
        const action = this.resolveAction(reference);
        if (!action) throw new Error(`Action not found: ${reference}`);
        const timestamp = nowIso(this.clock);
        if (action.status !== "ready" || (action.defer_until && action.defer_until > timestamp)) throw new Error("Daily Focus can only select an effective-ready Action");
        const focusStreakDays = this.focusStreakBefore(action.id, normalized.date);
        if (focusStreakDays >= this.maxConsecutiveFocusDaysWithoutFreshEvidence && !normalized.freshEvidenceRef) {
          throw new Error(`Daily Focus has already been selected for ${focusStreakDays} consecutive days; freshEvidenceRef is required`);
        }
        if (normalized.role === "support") {
          const count = this.db.prepare("SELECT COUNT(*) AS count FROM daily_focus WHERE date = ? AND role = 'support'").get(normalized.date).count;
          if (count >= this.supportFocusLimit) throw new Error(`Daily support focus limit is ${this.supportFocusLimit}`);
        }
        this.db.prepare("INSERT INTO daily_focus(date, action_id, role, selected_at, selected_by, reason) VALUES (?, ?, ?, ?, ?, ?)")
          .run(normalized.date, action.id, normalized.role, timestamp, normalized.actor, normalized.reason);
        this.writeEvent({ aggregateType: "action", aggregateId: action.id, eventType: "daily_focus_selected", fromState: action.status, toState: action.status, actor: normalized.actor, reason: normalized.reason, operationId: normalized.operationId, projectionVersion: action.revision });
        return { aggregateId: action.id, response: { date: normalized.date, action_id: action.id, human_id: action.human_id, role: normalized.role, reason: normalized.reason, fresh_evidence_ref: normalized.freshEvidenceRef } };
      }
    });
  }

  focusStreakBefore(actionId, date) {
    const dates = new Set(this.db.prepare("SELECT date FROM daily_focus WHERE action_id = ? AND date < ?").all(actionId, date).map((row) => row.date));
    let cursor = previousDateString(date);
    let streak = 0;
    while (dates.has(cursor)) {
      streak += 1;
      cursor = previousDateString(cursor);
    }
    return streak;
  }

  registerIntake(input) {
    const normalized = {
      sourceType: assertText(input.sourceType, "sourceType"),
      sourceId: assertText(String(input.sourceId ?? ""), "sourceId"),
      sourceHash: assertText(input.sourceHash, "sourceHash"),
      capturedAt: assertIso(input.capturedAt, "capturedAt") ?? nowIso(this.clock),
      runId: optionalText(input.runId)
    };
    return this.transaction(() => {
      const erased = this.db.prepare("SELECT 1 FROM erasure_tombstones WHERE aggregate_type = 'intake' AND aggregate_id = ?").get(`${normalized.sourceType}:${normalized.sourceId}`);
      if (erased) return { skipped: true, reason: "erasure_tombstone", source_type: normalized.sourceType, source_id: normalized.sourceId };
      const existing = this.db.prepare("SELECT * FROM intake_receipts WHERE source_type = ? AND source_id = ? AND source_hash = ?").get(normalized.sourceType, normalized.sourceId, normalized.sourceHash);
      if (existing) return { ...hydrateIntake(existing), existing: true };
      const latest = this.db.prepare("SELECT * FROM intake_receipts WHERE source_type = ? AND source_id = ? ORDER BY captured_at DESC LIMIT 1").get(normalized.sourceType, normalized.sourceId);
      if (latest && ["processed", "ignored", "quarantined"].includes(latest.status)) {
        return { skipped: true, reason: "source_already_terminal", source_type: normalized.sourceType, source_id: normalized.sourceId, receipt_id: latest.receipt_id };
      }
      if (latest?.status === "pending") {
        this.db.prepare("UPDATE intake_receipts SET status = 'ignored', processed_at = ?, last_error = 'superseded-by-source-update' WHERE receipt_id = ?")
          .run(nowIso(this.clock), latest.receipt_id);
      }
      const receiptId = randomUUID();
      this.db.prepare(`
        INSERT INTO intake_receipts(receipt_id, source_type, source_id, source_hash, captured_at, status, run_id)
        VALUES (?, ?, ?, ?, ?, 'pending', ?)
      `).run(receiptId, normalized.sourceType, normalized.sourceId, normalized.sourceHash, normalized.capturedAt, normalized.runId);
      return { ...hydrateIntake(this.db.prepare("SELECT * FROM intake_receipts WHERE receipt_id = ?").get(receiptId)), existing: false };
    });
  }

  processIntakeAsAction(input) {
    const normalized = {
      receiptId: assertText(input.receiptId, "receiptId"),
      title: assertText(input.title, "title"),
      commitmentRef: optionalText(input.commitmentRef),
      projectRef: optionalText(input.projectRef),
      dueAt: assertIso(input.dueAt, "dueAt"),
      deferUntil: assertIso(input.deferUntil, "deferUntil"),
      retentionClass: input.retentionClass ?? "ephemeral",
      activationScope: input.activationScope ?? "explicit_only",
      sensitivity: input.sensitivity ?? "private",
      actor: assertText(input.actor ?? "intake-triage", "actor"),
      operationId: assertText(input.operationId, "operationId"),
      runId: optionalText(input.runId)
    };
    if (normalized.dueAt && normalized.deferUntil && normalized.deferUntil > normalized.dueAt) throw new Error("deferUntil must not be later than dueAt");
    return this.runOperation({
      operationId: normalized.operationId,
      operationType: "intake.process-as-action",
      aggregateType: "action",
      input: normalized,
      mutate: () => {
        const receipt = hydrateIntake(this.db.prepare("SELECT * FROM intake_receipts WHERE receipt_id = ?").get(normalized.receiptId));
        if (!receipt) throw new Error(`Intake receipt not found: ${normalized.receiptId}`);
        if (receipt.status === "processed") throw new Error(`Intake receipt already processed: ${normalized.receiptId}`);
        if (!["pending", "failed"].includes(receipt.status)) throw new Error(`Intake receipt cannot create Action from status ${receipt.status}`);
        let commitment = null;
        if (normalized.commitmentRef) {
          commitment = this.resolveCommitment(normalized.commitmentRef);
          if (!commitment || commitment.status !== "active") throw new Error("Intake Action requires an active Commitment");
          if (normalized.projectRef && normalized.projectRef !== commitment.project_ref) throw new Error("Action projectRef conflicts with its Commitment");
        }
        const id = randomUUID();
        const humanId = this.nextHumanId("action");
        const timestamp = nowIso(this.clock);
        const sourceRef = `${receipt.source_type}:${receipt.source_id}`;
        this.db.prepare(`
          INSERT INTO actions(id, human_id, commitment_id, project_ref, title, status, due_at, defer_until, source_refs, retention_class, activation_scope, sensitivity, created_at, updated_at, created_by, updated_by)
          VALUES (?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, humanId, commitment?.id ?? null, commitment ? null : normalized.projectRef, normalized.title, normalized.dueAt, normalized.deferUntil, json([sourceRef]), normalized.retentionClass, normalized.activationScope, normalized.sensitivity, timestamp, timestamp, normalized.actor, normalized.actor);
        this.writeEvent({ aggregateType: "action", aggregateId: id, eventType: "action_created_from_intake", toState: "ready", actor: normalized.actor, sourceRef, operationId: normalized.operationId, runId: normalized.runId });
        this.db.prepare(`
          UPDATE intake_receipts SET status = 'processed', result_refs = ?, processed_at = ?, run_id = ?, operation_id = ?, attempt_count = attempt_count + 1, last_error = NULL
          WHERE receipt_id = ?
        `).run(json([`action:${id}`]), timestamp, normalized.runId, normalized.operationId, receipt.receipt_id);
        return { aggregateId: id, response: { action: this.resolveAction(id), receipt: hydrateIntake(this.db.prepare("SELECT * FROM intake_receipts WHERE receipt_id = ?").get(receipt.receipt_id)) } };
      }
    });
  }

  markIntake(reference, status, input = {}) {
    if (!["ignored", "quarantined", "failed", "pending"].includes(status)) throw new Error("Unsupported intake status");
    const receipt = this.db.prepare("SELECT * FROM intake_receipts WHERE receipt_id = ?").get(reference);
    if (!receipt) throw new Error(`Intake receipt not found: ${reference}`);
    const timestamp = nowIso(this.clock);
    this.db.prepare(`
      UPDATE intake_receipts SET status = ?, processed_at = ?, run_id = ?, attempt_count = attempt_count + 1,
        next_retry_at = ?, last_error = ? WHERE receipt_id = ?
    `).run(status, ["ignored", "quarantined"].includes(status) ? timestamp : null, optionalText(input.runId), assertIso(input.nextRetryAt, "nextRetryAt"), optionalText(input.lastError), reference);
    return hydrateIntake(this.db.prepare("SELECT * FROM intake_receipts WHERE receipt_id = ?").get(reference));
  }

  listIntake({ status } = {}) {
    const rows = status
      ? this.db.prepare("SELECT * FROM intake_receipts WHERE status = ? ORDER BY captured_at").all(status)
      : this.db.prepare("SELECT * FROM intake_receipts ORDER BY captured_at").all();
    return rows.map(hydrateIntake);
  }

  listOutbox({ status } = {}) {
    return status
      ? this.db.prepare("SELECT * FROM outbox WHERE status = ? ORDER BY created_at").all(status)
      : this.db.prepare("SELECT * FROM outbox ORDER BY created_at").all();
  }

  markOutbox(outboxIds, status, { error = null, targetRef = null } = {}) {
    if (!["pending", "processing", "delivered", "failed", "dead"].includes(status)) throw new Error("Unsupported outbox status");
    const ids = refs(outboxIds);
    const timestamp = nowIso(this.clock);
    return this.transaction(() => {
      const statement = this.db.prepare(`
        UPDATE outbox SET status = ?, target_ref = COALESCE(?, target_ref), attempt_count = attempt_count + 1,
          next_retry_at = NULL, last_error = ?, updated_at = ? WHERE outbox_id = ?
      `);
      let changed = 0;
      for (const id of ids) changed += statement.run(status, optionalText(targetRef), optionalText(error), timestamp, id).changes;
      return { requested: ids.length, changed, status };
    });
  }

  beginRun({ skill, trigger = "manual" }) {
    const runId = randomUUID();
    this.db.prepare("INSERT INTO system_runs(run_id, skill, trigger, started_at, status) VALUES (?, ?, ?, ?, 'running')")
      .run(runId, assertText(skill, "skill"), assertText(trigger, "trigger"), nowIso(this.clock));
    return { run_id: runId, status: "running" };
  }

  finishRun(runId, { status, errorClass = null, verificationStatus = null }) {
    if (!["succeeded", "failed", "partial"].includes(status)) throw new Error("Run status must be succeeded, failed, or partial");
    const result = this.db.prepare(`
      UPDATE system_runs SET ended_at = ?, status = ?, error_class = ?, verification_status = ?
      WHERE run_id = ? AND status = 'running'
    `).run(nowIso(this.clock), status, optionalText(errorClass), optionalText(verificationStatus), assertText(runId, "runId"));
    if (result.changes !== 1) throw new Error(`Running system run not found: ${runId}`);
    return this.db.prepare("SELECT * FROM system_runs WHERE run_id = ?").get(runId);
  }

  listRuns({ limit = 20 } = {}) {
    return this.db.prepare("SELECT * FROM system_runs ORDER BY started_at DESC LIMIT ?").all(Math.max(1, Math.min(Number(limit) || 20, 100)));
  }

  recordExperiment(input) {
    const metric = assertText(input.metric, "metric");
    const allowed = new Set(["maintenance_minutes", "resume_minutes", "attention_accepted", "attention_corrected", "waiting_missed", "duplicate_action", "cancelled_revived", "stage_result"]);
    if (!allowed.has(metric)) throw new Error(`Unsupported experiment metric: ${metric}`);
    const value = Number(input.value);
    if (!Number.isFinite(value)) throw new Error("value must be numeric");
    const observedOn = input.observedOn ?? localDate(this.clock(), this.timezone);
    this.db.prepare(`
      INSERT INTO experiment_observations(observation_id, observed_on, metric, value, note, source_ref, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), observedOn, metric, value, optionalText(input.note), optionalText(input.sourceRef), nowIso(this.clock));
    return { observed_on: observedOn, metric, value };
  }

  experimentReport() {
    return {
      totals: this.db.prepare("SELECT metric, COUNT(*) AS observations, SUM(value) AS total, AVG(value) AS average FROM experiment_observations GROUP BY metric ORDER BY metric").all(),
      daily: this.db.prepare("SELECT observed_on, metric, SUM(value) AS value FROM experiment_observations GROUP BY observed_on, metric ORDER BY observed_on, metric").all()
    };
  }

  eraseAction(reference, input) {
    const normalized = {
      reference: assertText(reference, "action reference"),
      expectedRevision: Number(input.expectedRevision),
      actor: assertText(input.actor ?? "owner", "actor"),
      operationId: assertText(input.operationId, "operationId")
    };
    if (!Number.isInteger(normalized.expectedRevision) || normalized.expectedRevision < 1) throw new Error("expectedRevision must be a positive integer");
    return this.runOperation({
      operationId: normalized.operationId,
      operationType: "action.erase",
      aggregateType: "action",
      input: normalized,
      mutate: () => {
        const current = this.resolveAction(reference);
        if (!current) throw new Error(`Action not found: ${reference}`);
        if (current.revision !== normalized.expectedRevision) throw new Error(`Action revision conflict: expected ${normalized.expectedRevision}`);
        const timestamp = nowIso(this.clock);
        for (const sourceRef of current.source_refs) {
          this.db.prepare("INSERT OR IGNORE INTO erasure_tombstones(tombstone_id, aggregate_type, aggregate_id, source_ref, erased_at, operation_id) VALUES (?, 'action', ?, ?, ?, ?)")
            .run(randomUUID(), current.id, sourceRef, timestamp, normalized.operationId);
          const [sourceType, ...sourceParts] = sourceRef.split(":");
          if (sourceType && sourceParts.length) {
            this.db.prepare("INSERT OR IGNORE INTO erasure_tombstones(tombstone_id, aggregate_type, aggregate_id, source_ref, erased_at, operation_id) VALUES (?, 'intake', ?, ?, ?, ?)")
              .run(randomUUID(), `${sourceType}:${sourceParts.join(":")}`, sourceRef, timestamp, normalized.operationId);
          }
        }
        this.db.prepare("DELETE FROM daily_focus WHERE action_id = ?").run(current.id);
        this.db.prepare("UPDATE action_events SET reason = '[erased]', source_ref = NULL, payload = '{}' WHERE aggregate_type = 'action' AND aggregate_id = ?").run(current.id);
        this.db.prepare("UPDATE operations SET response_json = ? WHERE aggregate_type = 'action' AND aggregate_id = ?").run(JSON.stringify({ id: current.id, human_id: current.human_id, erased: true }), current.id);
        this.db.prepare(`
          UPDATE actions SET title = '[erased]', status = 'cancelled', due_at = NULL, defer_until = NULL,
            waiting_for = NULL, follow_up_at = NULL, source_refs = '[]', result_refs = '[]', completion_evidence_refs = '[]',
            updated_at = ?, updated_by = ?, revision = revision + 1 WHERE id = ?
        `).run(timestamp, normalized.actor, current.id);
        this.writeEvent({ aggregateType: "action", aggregateId: current.id, eventType: "action_erased", fromState: current.status, toState: "cancelled", actor: normalized.actor, reason: "owner-requested-erasure", operationId: normalized.operationId, projectionVersion: normalized.expectedRevision + 1 });
        return { aggregateId: current.id, response: { id: current.id, human_id: current.human_id, erased: true, revision: normalized.expectedRevision + 1 } };
      }
    });
  }

  eraseCommitment(reference, input) {
    const normalized = {
      reference: assertText(reference, "commitment reference"),
      expectedRevision: Number(input.expectedRevision),
      actor: assertText(input.actor ?? "owner", "actor"),
      operationId: assertText(input.operationId, "operationId")
    };
    if (!Number.isInteger(normalized.expectedRevision) || normalized.expectedRevision < 1) throw new Error("expectedRevision must be a positive integer");
    return this.runOperation({
      operationId: normalized.operationId,
      operationType: "commitment.erase",
      aggregateType: "commitment",
      input: normalized,
      mutate: () => {
        const current = this.resolveCommitment(reference);
        if (!current) throw new Error(`Commitment not found: ${reference}`);
        if (current.revision !== normalized.expectedRevision) throw new Error(`Commitment revision conflict: expected ${normalized.expectedRevision}`);
        const timestamp = nowIso(this.clock);
        const actions = this.db.prepare("SELECT * FROM actions WHERE commitment_id = ?").all(current.id).map(hydrateAction);
        const sourceRefs = new Set([...current.origin_refs, ...current.decision_refs, ...current.result_refs]);
        for (const action of actions) for (const sourceRef of action.source_refs) sourceRefs.add(sourceRef);
        for (const sourceRef of sourceRefs) {
          this.db.prepare("INSERT OR IGNORE INTO erasure_tombstones(tombstone_id, aggregate_type, aggregate_id, source_ref, erased_at, operation_id) VALUES (?, 'commitment', ?, ?, ?, ?)")
            .run(randomUUID(), current.id, sourceRef, timestamp, normalized.operationId);
          const [sourceType, ...sourceParts] = sourceRef.split(":");
          if (sourceType && sourceParts.length) {
            this.db.prepare("INSERT OR IGNORE INTO erasure_tombstones(tombstone_id, aggregate_type, aggregate_id, source_ref, erased_at, operation_id) VALUES (?, 'intake', ?, ?, ?, ?)")
              .run(randomUUID(), `${sourceType}:${sourceParts.join(":")}`, sourceRef, timestamp, normalized.operationId);
          }
        }
        for (const action of actions) {
          this.db.prepare("INSERT OR IGNORE INTO erasure_tombstones(tombstone_id, aggregate_type, aggregate_id, source_ref, erased_at, operation_id) VALUES (?, 'action', ?, NULL, ?, ?)")
            .run(randomUUID(), action.id, timestamp, normalized.operationId);
        }
        this.db.prepare("DELETE FROM daily_focus WHERE action_id IN (SELECT id FROM actions WHERE commitment_id = ?)").run(current.id);
        this.db.prepare("UPDATE action_events SET reason = '[erased]', source_ref = NULL, payload = '{}' WHERE (aggregate_type = 'commitment' AND aggregate_id = ?) OR (aggregate_type = 'action' AND aggregate_id IN (SELECT id FROM actions WHERE commitment_id = ?))")
          .run(current.id, current.id);
        this.db.prepare("UPDATE operations SET response_json = ? WHERE (aggregate_type = 'commitment' AND aggregate_id = ?) OR (aggregate_type = 'action' AND aggregate_id IN (SELECT id FROM actions WHERE commitment_id = ?))")
          .run(JSON.stringify({ erased: true }), current.id, current.id);
        this.db.prepare(`
          UPDATE actions SET title = '[erased]', status = 'cancelled', due_at = NULL, defer_until = NULL,
            waiting_for = NULL, follow_up_at = NULL, source_refs = '[]', result_refs = '[]', completion_evidence_refs = '[]',
            updated_at = ?, updated_by = ?, revision = revision + 1 WHERE commitment_id = ?
        `).run(timestamp, normalized.actor, current.id);
        this.db.prepare(`
          UPDATE commitments SET title = '[erased]', project_ref = NULL, done_when = '[erased]', status = 'cancelled',
            review_at = NULL, origin_refs = '[]', decision_refs = '[]', result_refs = '[]',
            updated_at = ?, updated_by = ?, revision = revision + 1 WHERE id = ?
        `).run(timestamp, normalized.actor, current.id);
        this.writeEvent({ aggregateType: "commitment", aggregateId: current.id, eventType: "commitment_erased", fromState: current.status, toState: "cancelled", actor: normalized.actor, reason: "owner-requested-erasure", operationId: normalized.operationId, payload: { erased_actions: actions.length }, projectionVersion: normalized.expectedRevision + 1 });
        return { aggregateId: current.id, response: { id: current.id, human_id: current.human_id, erased: true, erased_actions: actions.length, revision: normalized.expectedRevision + 1 } };
      }
    });
  }

  compact() {
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    this.db.exec("VACUUM");
    return { compacted: true, database: this.databasePath };
  }

  currentView() {
    const today = localDate(this.clock(), this.timezone);
    return {
      generated_at: nowIso(this.clock),
      commitments: this.listCommitments().filter((item) => ["active", "paused"].includes(item.status)),
      actions: this.listActions().filter((item) => ["ready", "waiting"].includes(item.status)),
      daily_focus: this.db.prepare(`
        SELECT f.date, f.role, f.reason, a.id AS action_id, a.human_id, a.title, a.status
        FROM daily_focus f JOIN actions a ON a.id = f.action_id
        WHERE f.date = ? AND a.status NOT IN ('done','cancelled')
        ORDER BY CASE f.role WHEN 'primary' THEN 0 ELSE 1 END
      `).all(today),
      attention: this.attention()
    };
  }

  listCommitments({ status } = {}) {
    const rows = status
      ? this.db.prepare("SELECT * FROM commitments WHERE status = ? ORDER BY updated_at DESC").all(status)
      : this.db.prepare("SELECT * FROM commitments ORDER BY updated_at DESC").all();
    return rows.map(hydrateCommitment);
  }

  listActions({ status, commitmentRef } = {}) {
    if (commitmentRef) {
      const commitment = this.resolveCommitment(commitmentRef);
      if (!commitment) throw new Error(`Commitment not found: ${commitmentRef}`);
      const rows = status
        ? this.db.prepare("SELECT * FROM actions WHERE commitment_id = ? AND status = ? ORDER BY updated_at DESC").all(commitment.id, status)
        : this.db.prepare("SELECT * FROM actions WHERE commitment_id = ? ORDER BY updated_at DESC").all(commitment.id);
      return rows.map(hydrateAction);
    }
    const rows = status
      ? this.db.prepare("SELECT * FROM actions WHERE status = ? ORDER BY updated_at DESC").all(status)
      : this.db.prepare("SELECT * FROM actions ORDER BY updated_at DESC").all();
    return rows.map(hydrateAction);
  }

  attention({ at = this.clock() } = {}) {
    const now = at instanceof Date ? at : new Date(at);
    if (Number.isNaN(now.getTime())) throw new Error("at must be a valid date/time");
    const nowText = now.toISOString();
    const today = localDate(now, this.timezone);
    const yesterday = localDate(new Date(now.getTime() - 86400000), this.timezone);
    const endOfToday = nextLocalDateBoundary(now, this.timezone);
    const staleBefore = new Date(now.getTime() - this.staleCommitmentDays * 86400000).toISOString();
    const items = [];
    const seen = new Set();
    const push = (item) => {
      const key = `${item.kind}:${item.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      items.push(item);
    };

    for (const row of this.db.prepare(`SELECT * FROM actions WHERE status IN ('ready','waiting') AND due_at IS NOT NULL AND due_at < ? ORDER BY due_at`).all(endOfToday)) {
      push({ kind: "action", id: row.id, human_id: row.human_id, priority: 1, reason_code: "due", reason: `截止时间已到或在今天：${row.due_at}`, consequence: "继续忽略可能造成承诺逾期", suggested_action: "完成、重排或取消该 Action" });
    }
    for (const row of this.db.prepare("SELECT * FROM actions WHERE status = 'waiting' AND follow_up_at <= ? ORDER BY follow_up_at").all(nowText)) {
      push({ kind: "action", id: row.id, human_id: row.human_id, priority: 2, reason_code: "follow_up", reason: `Waiting 已到跟进时间：${row.follow_up_at}`, consequence: "依赖可能持续无人处理", suggested_action: "跟进等待对象或重新判断状态" });
    }
    for (const row of this.db.prepare(`
      SELECT a.* FROM daily_focus f JOIN actions a ON a.id = f.action_id
      WHERE f.date = ? AND a.status NOT IN ('done','cancelled') ORDER BY CASE f.role WHEN 'primary' THEN 0 ELSE 1 END
    `).all(yesterday)) {
      const focusStreakDays = this.focusStreakBefore(row.id, today);
      const staleFocus = focusStreakDays >= this.maxConsecutiveFocusDaysWithoutFreshEvidence;
      push({
        kind: "action",
        id: row.id,
        human_id: row.human_id,
        priority: 3,
        reason_code: staleFocus ? "stale_focus" : "unfinished_focus",
        reason: staleFocus ? `已连续领取 ${focusStreakDays} 天且仍未完成` : "昨日 Daily Focus 尚未完成",
        consequence: staleFocus ? "机械续领会让过期事项持续占用今日注意力" : "领取事项可能在换日后失去去向",
        suggested_action: staleFocus ? "先核对最新进度；无新证据时转等待、完成或取消" : "重新领取、等待、完成或取消",
        focus_streak_days: focusStreakDays,
        auto_claim_eligible: !staleFocus
      });
    }
    for (const row of this.db.prepare("SELECT * FROM actions WHERE status = 'ready' AND defer_until IS NOT NULL AND defer_until <= ? ORDER BY defer_until").all(nowText)) {
      push({ kind: "action", id: row.id, human_id: row.human_id, priority: 4, reason_code: "defer_reached", reason: `延后时间已到：${row.defer_until}`, consequence: "原先暂缓的行动会继续沉底", suggested_action: "现在执行或重新安排" });
    }
    for (const row of this.db.prepare(`
      SELECT c.* FROM commitments c
      WHERE c.status = 'active' AND NOT EXISTS (
        SELECT 1 FROM actions a WHERE a.commitment_id = c.id AND a.status IN ('ready','waiting')
      ) ORDER BY c.updated_at
    `).all()) {
      push({ kind: "commitment", id: row.id, human_id: row.human_id, priority: 5, reason_code: "stalled", reason: "active Commitment 没有 ready、waiting 或 scheduled Action", consequence: "阶段结果没有可恢复的推进路径", suggested_action: "创建下一 Action，或暂停、验收、取消该 Commitment" });
    }
    for (const row of this.db.prepare("SELECT * FROM commitments WHERE status = 'active' AND last_confirmed_at <= ? ORDER BY last_confirmed_at").all(staleBefore)) {
      push({ kind: "commitment", id: row.id, human_id: row.human_id, priority: 6, reason_code: "stale", reason: `${this.staleCommitmentDays} 天以上未确认`, consequence: "当前承诺可能已经失效或脱离现实", suggested_action: "确认继续、暂停、验收或取消" });
    }
    for (const row of this.db.prepare("SELECT * FROM commitments WHERE status = 'paused' AND review_at <= ? ORDER BY review_at").all(nowText)) {
      push({ kind: "commitment", id: row.id, human_id: row.human_id, priority: 7, reason_code: "review_due", reason: `暂停复核时间已到：${row.review_at}`, consequence: "暂停事项可能无限期滞留", suggested_action: "恢复或取消该 Commitment" });
    }
    return { generated_at: nowText, date: today, items };
  }

  status() {
    return {
      database: this.databasePath,
      schema_version: this.db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get().version,
      commitments: this.db.prepare("SELECT COUNT(*) AS count FROM commitments").get().count,
      actions: this.db.prepare("SELECT COUNT(*) AS count FROM actions").get().count,
      pending_outbox: this.db.prepare("SELECT COUNT(*) AS count FROM outbox WHERE status IN ('pending','failed')").get().count,
      pending_intake: this.db.prepare("SELECT COUNT(*) AS count FROM intake_receipts WHERE status = 'pending'").get().count,
      runs: this.db.prepare("SELECT COUNT(*) AS count FROM system_runs").get().count,
      integrity: this.db.prepare("PRAGMA integrity_check").get().integrity_check
    };
  }
}

export function openActionGateway(options) {
  return new ActionGateway(options);
}
