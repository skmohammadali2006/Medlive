import React, { useState } from "react";
import { X } from "lucide-react";
import { badgeTone, formatDateTime, formatInr } from "../api/client";

function formatCellValue(key: string, val: unknown): React.ReactNode {
  if (val === null || val === undefined || val === "") return "—";
  if (typeof val === "boolean") {
    return <span className={`badge ${val ? "success" : "neutral"}`}>{val ? "Yes" : "No"}</span>;
  }
  if (key.endsWith("_paise") && typeof val === "number") {
    return <span className="num">{formatInr(val)}</span>;
  }
  if ((key.endsWith("_at") || key === "activity_date") && typeof val === "string") {
    return <span className="num">{key === "activity_date" ? val : formatDateTime(val)}</span>;
  }
  if (
    ["status", "verification_status", "payment_status", "result", "severity", "review_status", "escalation_status", "account_status"].includes(
      key,
    )
  ) {
    return <span className={`badge ${badgeTone(String(val))}`}>{String(val)}</span>;
  }
  if (typeof val === "object") {
    return <span className="kpi-meta">{Array.isArray(val) ? `${val.length} items` : `${Object.keys(val as object).length} fields`}</span>;
  }
  return String(val);
}

function humanizeKey(key: string): string {
  return key
    .replace(/_paise$/i, " (INR)")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function KeyValueCard({
  title,
  data,
  fields,
  emptyMessage = "No details available.",
}: {
  title?: string;
  data: Record<string, unknown> | null | undefined;
  fields?: Array<{ key: string; label?: string }>;
  emptyMessage?: string;
}) {
  if (!data || Object.keys(data).length === 0) {
    return (
      <div className="card">
        {title ? <div className="kpi-label" style={{ marginBottom: 8 }}>{title}</div> : null}
        <div className="kpi-meta">{emptyMessage}</div>
      </div>
    );
  }

  const keys = fields
    ? fields.map((f) => ({ key: f.key, label: f.label ?? humanizeKey(f.key) }))
    : Object.keys(data).map((k) => ({ key: k, label: humanizeKey(k) }));

  return (
    <div className="card">
      {title ? <div className="kpi-label" style={{ marginBottom: 10 }}>{title}</div> : null}
      <div className="kv-grid">
        {keys.map(({ key, label }) => (
          <div key={key} className="kv-item">
            <div className="kv-label">{label}</div>
            <div className={`kv-value ${key.includes("id") ? "mono" : ""}`}>{formatCellValue(key, data[key])}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function DataTable({
  rows,
  columns,
  empty = "No records found.",
  onRowClick,
}: {
  rows: Array<Record<string, unknown>>;
  columns?: Array<{ key: string; label?: string; render?: (row: Record<string, unknown>) => React.ReactNode }>;
  empty?: string;
  onRowClick?: (row: Record<string, unknown>) => void;
}) {
  if (!rows || rows.length === 0) {
    return <div className="kpi-meta">{empty}</div>;
  }

  const cols =
    columns ??
    Object.keys(rows[0] ?? {})
      .slice(0, 7)
      .map((k) => ({ key: k, label: humanizeKey(k), render: undefined }));

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {cols.map((col) => (
              <th key={col.key}>{col.label ?? humanizeKey(col.key)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, idx) => (
            <tr
              key={String(row.id ?? idx)}
              style={onRowClick ? { cursor: "pointer" } : undefined}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
            >
              {cols.map((col) => (
                <td key={col.key} className={col.key.includes("id") ? "mono" : ""}>
                  {col.render ? col.render(row) : formatCellValue(col.key, row[col.key])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TimelineList({
  items,
  empty = "No activity timeline events recorded.",
}: {
  items: Array<{ title: string; timestamp?: string | null; detail?: string | null; status?: string | null }>;
  empty?: string;
}) {
  if (!items || items.length === 0) {
    return <div className="kpi-meta">{empty}</div>;
  }

  return (
    <div className="timeline-list">
      {items.map((item, idx) => (
        <div key={idx} className="timeline-row">
          <div className="timeline-dot" />
          <div style={{ flex: 1 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <strong>{item.title}</strong>
              {item.status ? <span className={`badge ${badgeTone(item.status)}`}>{item.status}</span> : null}
            </div>
            {item.detail ? <div className="kpi-meta" style={{ marginTop: 2 }}>{item.detail}</div> : null}
            {item.timestamp ? <div className="kpi-meta num" style={{ marginTop: 4 }}>{formatDateTime(item.timestamp)}</div> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

export function ReasonActionModal({
  title,
  description,
  confirmLabel = "Confirm Action",
  danger = false,
  minReasonLength = 5,
  reasonPlaceholder = "Enter documented clinical/operational reason...",
  requireReason = true,
  children,
  onClose,
  onConfirm,
}: {
  title: string;
  description?: string;
  confirmLabel?: string;
  danger?: boolean;
  minReasonLength?: number;
  reasonPlaceholder?: string;
  requireReason?: boolean;
  children?: React.ReactNode;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void> | void;
}) {
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (requireReason && reason.trim().length < minReasonLength) {
      setErr(`Please provide a reason of at least ${minReasonLength} characters.`);
      return;
    }
    setSubmitting(true);
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Action failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>{title}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close modal">
            <X size={16} />
          </button>
        </div>
        {description ? <p className="kpi-meta" style={{ margin: 0 }}>{description}</p> : null}
        {err ? <div className="banner danger">{err}</div> : null}

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {children}
          {requireReason ? (
            <textarea
              className="textarea"
              placeholder={reasonPlaceholder}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
            />
          ) : null}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
            <button type="button" className="btn" onClick={onClose} disabled={submitting}>Cancel</button>
            <button type="submit" className={`btn ${danger ? "btn-danger" : "btn-primary"}`} disabled={submitting}>
              {submitting ? "Processing..." : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
