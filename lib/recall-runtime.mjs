import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS recall_documents (
  id INTEGER PRIMARY KEY,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  source_url TEXT NOT NULL,
  updated_at TEXT,
  indexed_at TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  validity TEXT NOT NULL CHECK (validity IN ('current','superseded','unknown')),
  activation_scope TEXT NOT NULL CHECK (activation_scope IN ('explicit_only','current_project','global_recall')),
  sensitivity TEXT NOT NULL CHECK (sensitivity IN ('private','restricted','shareable')),
  UNIQUE (source_type, source_id)
);

CREATE VIRTUAL TABLE IF NOT EXISTS recall_documents_fts USING fts5(
  title,
  body,
  content='recall_documents',
  content_rowid='id',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS recall_documents_ai AFTER INSERT ON recall_documents BEGIN
  INSERT INTO recall_documents_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;
CREATE TRIGGER IF NOT EXISTS recall_documents_ad AFTER DELETE ON recall_documents BEGIN
  INSERT INTO recall_documents_fts(recall_documents_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
END;
CREATE TRIGGER IF NOT EXISTS recall_documents_au AFTER UPDATE ON recall_documents BEGIN
  INSERT INTO recall_documents_fts(recall_documents_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
  INSERT INTO recall_documents_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;

CREATE TABLE IF NOT EXISTS recall_tombstones (
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  erased_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY (source_type, source_id)
);

CREATE TABLE IF NOT EXISTS recall_sync_state (
  source_key TEXT PRIMARY KEY,
  last_started_at TEXT,
  last_completed_at TEXT,
  last_status TEXT,
  documents_seen INTEGER NOT NULL DEFAULT 0,
  documents_indexed INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
`;

function text(value, name) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
}

function queryTerms(query) {
  return text(query, "query").split(/\s+/).filter(Boolean);
}

function ftsQuery(terms) {
  return terms
    .map((term) => `"${term.replaceAll('"', '""')}"`)
    .join(" AND ");
}

function normalizeDocument(document) {
  const normalized = {
    sourceType: text(document.sourceType, "sourceType"),
    sourceId: text(String(document.sourceId ?? ""), "sourceId"),
    title: text(document.title, "title"),
    body: text(document.body, "body"),
    sourceUrl: text(document.sourceUrl, "sourceUrl"),
    updatedAt: document.updatedAt ? new Date(document.updatedAt).toISOString() : null,
    validity: document.validity ?? "unknown",
    activationScope: document.activationScope ?? "explicit_only",
    sensitivity: document.sensitivity ?? "private"
  };
  if (!["current", "superseded", "unknown"].includes(normalized.validity)) throw new Error("validity must be current, superseded, or unknown");
  if (!["explicit_only", "current_project", "global_recall"].includes(normalized.activationScope)) throw new Error("invalid activationScope");
  if (!["private", "restricted", "shareable"].includes(normalized.sensitivity)) throw new Error("invalid sensitivity");
  return normalized;
}

export class RecallRuntime {
  constructor({ databasePath, clock = () => new Date() } = {}) {
    if (!databasePath) throw new Error("databasePath is required");
    this.databasePath = resolve(databasePath);
    this.clock = clock;
    mkdirSync(dirname(this.databasePath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(this.databasePath);
    this.db.exec(SCHEMA);
    chmodSync(this.databasePath, 0o600);
  }

  close() {
    this.db.close();
  }

  index(documents) {
    if (!Array.isArray(documents)) throw new Error("documents must be an array");
    const statement = this.db.prepare(`
      INSERT INTO recall_documents(source_type, source_id, title, body, source_url, updated_at, indexed_at, content_hash, validity, activation_scope, sensitivity)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_type, source_id) DO UPDATE SET
        title = excluded.title,
        body = excluded.body,
        source_url = excluded.source_url,
        updated_at = excluded.updated_at,
        indexed_at = excluded.indexed_at,
        content_hash = excluded.content_hash,
        validity = excluded.validity,
        activation_scope = excluded.activation_scope,
        sensitivity = excluded.sensitivity
    `);
    let indexed = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const input of documents) {
        const document = normalizeDocument(input);
        const tombstone = this.db.prepare("SELECT 1 FROM recall_tombstones WHERE source_type = ? AND source_id = ?").get(document.sourceType, document.sourceId);
        if (tombstone) continue;
        const hash = createHash("sha256").update(`${document.title}\n${document.body}`).digest("hex");
        statement.run(document.sourceType, document.sourceId, document.title, document.body, document.sourceUrl, document.updatedAt, this.clock().toISOString(), hash, document.validity, document.activationScope, document.sensitivity);
        indexed += 1;
      }
      this.db.exec("COMMIT");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
    return { indexed, skipped_tombstones: documents.length - indexed, total: this.status().documents };
  }

  isTombstoned(sourceType, sourceId) {
    return Boolean(this.db.prepare("SELECT 1 FROM recall_tombstones WHERE source_type = ? AND source_id = ?")
      .get(text(sourceType, "sourceType"), text(String(sourceId ?? ""), "sourceId")));
  }

  metadata(sourceType, sourceId) {
    return this.db.prepare("SELECT source_type, source_id, updated_at, content_hash, indexed_at FROM recall_documents WHERE source_type = ? AND source_id = ?")
      .get(text(sourceType, "sourceType"), text(String(sourceId ?? ""), "sourceId")) ?? null;
  }

  reconcile(sourceType, seenSourceIds) {
    const type = text(sourceType, "sourceType");
    const seen = new Set(seenSourceIds.map((item) => String(item)));
    const rows = this.db.prepare("SELECT source_id FROM recall_documents WHERE source_type = ?").all(type);
    const remove = rows.filter((row) => !seen.has(row.source_id)).map((row) => row.source_id);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const statement = this.db.prepare("DELETE FROM recall_documents WHERE source_type = ? AND source_id = ?");
      for (const sourceId of remove) statement.run(type, sourceId);
      this.db.exec("COMMIT");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
    return { removed: remove.length, source_type: type };
  }

  remove(sourceType, sourceId, { tombstone = true, reason = "owner-requested-erasure" } = {}) {
    const type = text(sourceType, "sourceType");
    const id = text(String(sourceId ?? ""), "sourceId");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const removed = this.db.prepare("DELETE FROM recall_documents WHERE source_type = ? AND source_id = ?").run(type, id).changes;
      if (tombstone) {
        this.db.prepare(`
          INSERT INTO recall_tombstones(source_type, source_id, erased_at, reason) VALUES (?, ?, ?, ?)
          ON CONFLICT(source_type, source_id) DO UPDATE SET erased_at = excluded.erased_at, reason = excluded.reason
        `).run(type, id, this.clock().toISOString(), text(reason, "reason"));
      }
      this.db.exec("COMMIT");
      return { removed, tombstoned: tombstone, source_type: type, source_id: id };
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  restoreSource(sourceType, sourceId) {
    const removed = this.db.prepare("DELETE FROM recall_tombstones WHERE source_type = ? AND source_id = ?")
      .run(text(sourceType, "sourceType"), text(String(sourceId ?? ""), "sourceId")).changes;
    return { restored: removed === 1 };
  }

  startSync(sourceKey) {
    const timestamp = this.clock().toISOString();
    this.db.prepare(`
      INSERT INTO recall_sync_state(source_key, last_started_at, last_status) VALUES (?, ?, 'running')
      ON CONFLICT(source_key) DO UPDATE SET last_started_at = excluded.last_started_at, last_status = 'running', last_error = NULL
    `).run(text(sourceKey, "sourceKey"), timestamp);
    return timestamp;
  }

  progressSync(sourceKey, { seen = 0, indexed = 0 }) {
    const result = this.db.prepare(`
      UPDATE recall_sync_state SET documents_seen = ?, documents_indexed = ?
      WHERE source_key = ? AND last_status = 'running'
    `).run(seen, indexed, text(sourceKey, "sourceKey"));
    if (result.changes !== 1) throw new Error(`Running Recall sync not found: ${sourceKey}`);
  }

  finishSync(sourceKey, { status, seen = 0, indexed = 0, error = null }) {
    this.db.prepare(`
      UPDATE recall_sync_state SET last_completed_at = ?, last_status = ?, documents_seen = ?, documents_indexed = ?, last_error = ?
      WHERE source_key = ?
    `).run(this.clock().toISOString(), status, seen, indexed, error, text(sourceKey, "sourceKey"));
  }

  search(query, { limit = 10, includeSuperseded = false, proactive = false, projectSource = "", maxSensitivity = "private" } = {}) {
    const sensitivity = {
      private: ["private", "restricted", "shareable"],
      restricted: ["restricted", "shareable"],
      shareable: ["shareable"]
    }[maxSensitivity];
    if (!sensitivity) throw new Error("maxSensitivity must be private, restricted, or shareable");
    const terms = queryTerms(query);
    const longTerms = terms.filter((term) => [...term].length >= 3);
    const shortTerms = terms.filter((term) => [...term].length < 3);
    const where = [];
    const parameters = [];
    if (longTerms.length) {
      where.push("recall_documents_fts MATCH ?");
      parameters.push(ftsQuery(longTerms));
    }
    for (const term of shortTerms) {
      where.push("(d.title LIKE ? OR d.body LIKE ?)");
      parameters.push(`%${term}%`, `%${term}%`);
    }
    if (!includeSuperseded) where.push("d.validity != 'superseded'");
    where.push("(d.activation_scope != 'current_project' OR d.source_type = ?)");
    parameters.push(projectSource);
    if (proactive) where.push("d.activation_scope != 'explicit_only'");
    where.push(`d.sensitivity IN (${sensitivity.map(() => "?").join(",")})`);
    parameters.push(...sensitivity, Math.max(1, Math.min(Number(limit) || 10, 50)));
    const source = longTerms.length
      ? "recall_documents_fts JOIN recall_documents d ON d.id = recall_documents_fts.rowid"
      : "recall_documents d";
    const score = longTerms.length ? "bm25(recall_documents_fts)" : "0";
    const snippet = longTerms.length
      ? "snippet(recall_documents_fts, 1, '[', ']', '…', 32)"
      : "substr(d.body, 1, 240)";
    return this.db.prepare(`
      SELECT d.source_type, d.source_id, d.title, d.source_url, d.updated_at,
             d.validity AS indexed_validity,
             CASE WHEN d.validity='current' THEN 'unknown' ELSE d.validity END AS validity,
             '仅作检索候选，现行性与许可需回原文核实' AS usage_note,
             d.activation_scope, d.sensitivity, ${score} AS score,
             ${snippet} AS snippet
      FROM ${source}
      WHERE ${where.join(" AND ")}
      ORDER BY score
      LIMIT ?
    `).all(...parameters);
  }

  clear() {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec("DELETE FROM recall_documents");
      this.db.exec("COMMIT");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  compact() {
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    this.db.exec("VACUUM");
    return { compacted: true, database: this.databasePath };
  }

  status() {
    return {
      database: this.databasePath,
      authority: "derived-index",
      retrieval: "sqlite-fts5-bm25",
      documents: this.db.prepare("SELECT COUNT(*) AS count FROM recall_documents").get().count,
      current: this.db.prepare("SELECT COUNT(*) AS count FROM recall_documents WHERE validity = 'current'").get().count,
      superseded: this.db.prepare("SELECT COUNT(*) AS count FROM recall_documents WHERE validity = 'superseded'").get().count,
      unknown: this.db.prepare("SELECT COUNT(*) AS count FROM recall_documents WHERE validity = 'unknown'").get().count,
      tombstones: this.db.prepare("SELECT COUNT(*) AS count FROM recall_tombstones").get().count,
      integrity: this.db.prepare("PRAGMA integrity_check").get().integrity_check,
      sync: this.db.prepare("SELECT * FROM recall_sync_state ORDER BY source_key").all()
    };
  }
}
