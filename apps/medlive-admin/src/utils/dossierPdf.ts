import { formatDateTime, formatInr } from "../api/client";

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN_X = 42;
const CONTENT_W = PAGE_W - MARGIN_X * 2;
const TOP_Y = PAGE_H - 48;
const BOTTOM_Y = 52;

type PdfFont = "F1" | "F2"; // F1 = Helvetica, F2 = Helvetica-Bold

function toPdfAscii(input: unknown): string {
  if (input == null) return "-";
  const raw = typeof input === "string" ? input : typeof input === "number" || typeof input === "boolean" ? String(input) : JSON.stringify(input);
  const replaced = raw
    .replace(/₹/g, "Rs. ")
    .replace(/[\u2014\u2013]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2022/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00B1/g, "+/-")
    .replace(/[\r\n\t]+/g, " ")
    .trim();
  if (!replaced) return "-";
  let out = "";
  for (let i = 0; i < replaced.length; i++) {
    const code = replaced.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      out += replaced[i];
    } else if (code >= 160 && code <= 255) {
      out += replaced[i];
    } else {
      out += "?";
    }
  }
  return out;
}

function pdfEscape(str: string): string {
  return str.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrapText(text: string, maxCharsPerLine: number): string[] {
  const clean = toPdfAscii(text);
  if (clean.length <= maxCharsPerLine) return [clean];
  const words = clean.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const w of words) {
    if (!current) {
      if (w.length <= maxCharsPerLine) {
        current = w;
      } else {
        for (let i = 0; i < w.length; i += maxCharsPerLine) {
          lines.push(w.slice(i, i + maxCharsPerLine));
        }
      }
    } else if (current.length + 1 + w.length <= maxCharsPerLine) {
      current += ` ${w}`;
    } else {
      lines.push(current);
      if (w.length <= maxCharsPerLine) {
        current = w;
      } else {
        current = "";
        for (let i = 0; i < w.length; i += maxCharsPerLine) {
          const chunk = w.slice(i, i + maxCharsPerLine);
          if (i + maxCharsPerLine >= w.length) current = chunk;
          else lines.push(chunk);
        }
      }
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : ["-"];
}

function fmtMoney(paise: unknown): string {
  const n = Number(paise ?? 0);
  if (!Number.isFinite(n)) return "Rs. 0.00";
  return toPdfAscii(formatInr(n));
}

function fmtDt(val: unknown): string {
  if (!val) return "-";
  return toPdfAscii(formatDateTime(String(val)));
}

class PdfDocBuilder {
  private pages: string[][] = [];
  private currentOps: string[] = [];
  private cursorY = TOP_Y;

  constructor(private readonly reportHeaderLabel: string) {
    this.startPage(false);
  }

  private startPage(withContinuationHeader: boolean) {
    if (this.currentOps.length > 0) {
      this.pages.push(this.currentOps);
    }
    this.currentOps = [];
    this.cursorY = TOP_Y;
    if (withContinuationHeader) {
      this.drawText(MARGIN_X, PAGE_H - 28, "F1", 8, [0.45, 0.5, 0.58], this.reportHeaderLabel);
      this.drawLine(MARGIN_X, PAGE_H - 34, PAGE_W - MARGIN_X, PAGE_H - 34, [0.88, 0.9, 0.94], 0.6);
      this.cursorY = PAGE_H - 52;
    }
  }

  ensureSpace(heightNeeded: number) {
    if (this.cursorY - heightNeeded < BOTTOM_Y) {
      this.startPage(true);
    }
  }

  private drawRect(x: number, y: number, w: number, h: number, rgb: [number, number, number]) {
    this.currentOps.push(`${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`);
  }

  private drawStrokeRect(x: number, y: number, w: number, h: number, rgb: [number, number, number], width = 0.7) {
    this.currentOps.push(`${width} w ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} RG ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S`);
  }

  private drawLine(x1: number, y1: number, x2: number, y2: number, rgb: [number, number, number], width = 0.7) {
    this.currentOps.push(`${width} w ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} RG ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S`);
  }

  private drawText(x: number, y: number, font: PdfFont, size: number, rgb: [number, number, number], text: string) {
    const safe = pdfEscape(toPdfAscii(text));
    this.currentOps.push(`BT /${font} ${size} Tf ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg ${x.toFixed(1)} ${y.toFixed(1)} Td (${safe}) Tj ET`);
  }

  addTitleBanner(eyebrow: string, title: string, subtitle: string) {
    this.drawRect(0, PAGE_H - 84, PAGE_W, 84, [0.137, 0.2, 0.557]); // MedLive Clinical Indigo #23338E
    this.drawRect(0, PAGE_H - 88, PAGE_W, 4, [0.078, 0.745, 0.941]); // MedLive Cyan #14BEF0
    this.drawText(MARGIN_X, PAGE_H - 28, "F2", 8.5, [0.68, 0.88, 0.98], eyebrow.toUpperCase());
    this.drawText(MARGIN_X, PAGE_H - 50, "F2", 18, [1, 1, 1], title);
    this.drawText(MARGIN_X, PAGE_H - 69, "F1", 9.5, [0.85, 0.9, 0.98], subtitle);
    this.cursorY = PAGE_H - 108;
  }

  addKpiStrip(items: Array<{ label: string; value: string }>) {
    if (items.length === 0) return;
    this.ensureSpace(52);
    const gap = 8;
    const cardW = (CONTENT_W - gap * (items.length - 1)) / items.length;
    const cardH = 42;
    const topY = this.cursorY;
    const bottomY = topY - cardH;
    items.forEach((item, idx) => {
      const x = MARGIN_X + idx * (cardW + gap);
      this.drawRect(x, bottomY, cardW, cardH, [0.96, 0.97, 0.99]);
      this.drawStrokeRect(x, bottomY, cardW, cardH, [0.86, 0.89, 0.94], 0.6);
      this.drawText(x + 9, topY - 14, "F2", 7.5, [0.38, 0.44, 0.54], item.label.toUpperCase());
      this.drawText(x + 9, topY - 31, "F2", 12, [0.08, 0.14, 0.3], item.value);
    });
    this.cursorY -= cardH + 14;
  }

  addSectionHeading(title: string) {
    this.ensureSpace(32);
    this.cursorY -= 4;
    this.drawText(MARGIN_X, this.cursorY - 12, "F2", 11.5, [0.137, 0.2, 0.557], title.toUpperCase());
    this.drawLine(MARGIN_X, this.cursorY - 17, PAGE_W - MARGIN_X, this.cursorY - 17, [0.137, 0.2, 0.557], 1.1);
    this.cursorY -= 26;
  }

  addNoticeBox(message: string) {
    const lines = wrapText(message, 84);
    const boxH = lines.length * 13 + 14;
    this.ensureSpace(boxH + 6);
    const bottomY = this.cursorY - boxH;
    this.drawRect(MARGIN_X, bottomY, CONTENT_W, boxH, [0.97, 0.975, 0.99]);
    this.drawStrokeRect(MARGIN_X, bottomY, CONTENT_W, boxH, [0.85, 0.88, 0.94], 0.6);
    lines.forEach((line, i) => {
      this.drawText(MARGIN_X + 10, this.cursorY - 15 - i * 13, "F1", 9, [0.3, 0.36, 0.46], line);
    });
    this.cursorY -= boxH + 10;
  }

  addKeyValueRows(pairs: Array<[string, string]>) {
    const labelW = 152;
    const valX = MARGIN_X + labelW + 8;
    const maxValChars = 64;
    for (let idx = 0; idx < pairs.length; idx++) {
      const [label, rawVal] = pairs[idx];
      const valLines = wrapText(rawVal, maxValChars);
      const rowH = Math.max(17, valLines.length * 12.5 + 5);
      this.ensureSpace(rowH + 2);
      if (idx % 2 === 0) {
        this.drawRect(MARGIN_X, this.cursorY - rowH + 3, CONTENT_W, rowH, [0.975, 0.98, 0.992]);
      }
      this.drawText(MARGIN_X + 6, this.cursorY - 10, "F2", 8.8, [0.33, 0.39, 0.49], label);
      valLines.forEach((line, li) => {
        this.drawText(valX, this.cursorY - 10 - li * 12.5, "F1", 9, [0.09, 0.13, 0.22], line);
      });
      this.cursorY -= rowH;
    }
    this.cursorY -= 8;
  }

  addRecordCard(title: string, subtitle: string | null, details: Array<[string, string]>) {
    const wrappedDetails = details.map(([k, v]) => ({ k, lines: wrapText(v, 70) }));
    const bodyLinesCount = wrappedDetails.reduce((acc, d) => acc + d.lines.length, 0);
    const headerH = subtitle ? 28 : 18;
    const cardH = headerH + bodyLinesCount * 12 + 12;

    if (cardH <= TOP_Y - BOTTOM_Y - 16) {
      this.ensureSpace(cardH + 8);
      const bottomY = this.cursorY - cardH;
      this.drawRect(MARGIN_X, bottomY, CONTENT_W, cardH, [0.988, 0.991, 0.996]);
      this.drawStrokeRect(MARGIN_X, bottomY, CONTENT_W, cardH, [0.87, 0.895, 0.94], 0.6);
      this.drawText(MARGIN_X + 10, this.cursorY - 14, "F2", 9.5, [0.09, 0.14, 0.26], wrapText(title, 82)[0]);
      if (subtitle) {
        this.drawText(MARGIN_X + 10, this.cursorY - 26, "F1", 8.2, [0.38, 0.44, 0.54], wrapText(subtitle, 90)[0]);
      }
      let lineY = this.cursorY - headerH - 8;
      for (const d of wrappedDetails) {
        this.drawText(MARGIN_X + 10, lineY, "F2", 8.3, [0.35, 0.41, 0.5], `${d.k}:`);
        d.lines.forEach((ln, li) => {
          this.drawText(MARGIN_X + 112, lineY - li * 12, "F1", 8.5, [0.12, 0.16, 0.24], ln);
        });
        lineY -= d.lines.length * 12;
      }
      this.cursorY -= cardH + 7;
    } else {
      // Fallback for unusually large multi-paragraph records
      this.ensureSpace(32);
      this.drawText(MARGIN_X + 4, this.cursorY - 12, "F2", 9.5, [0.09, 0.14, 0.26], wrapText(title, 84)[0]);
      this.cursorY -= 16;
      if (subtitle) {
        this.drawText(MARGIN_X + 4, this.cursorY - 10, "F1", 8.2, [0.38, 0.44, 0.54], wrapText(subtitle, 92)[0]);
        this.cursorY -= 14;
      }
      this.addKeyValueRows(details);
    }
  }

  buildBlob(): Blob {
    if (this.currentOps.length > 0) {
      this.pages.push(this.currentOps);
      this.currentOps = [];
    }
    if (this.pages.length === 0) this.pages.push([]);

    const totalPages = this.pages.length;
    const footerTime = toPdfAscii(new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }));

    const renderedPages = this.pages.map((ops, index) => {
      const pageNum = index + 1;
      const footerOps = [
        `0.6 w 0.870 0.895 0.940 RG ${MARGIN_X} 36 m ${PAGE_W - MARGIN_X} 36 l S`,
        `BT /F1 8 Tf 0.420 0.470 0.560 rg ${MARGIN_X} 24 Td (${pdfEscape(`MedLive Admin Control Center  -  Generated ${footerTime} IST`)}) Tj ET`,
        `BT /F2 8 Tf 0.420 0.470 0.560 rg ${PAGE_W - MARGIN_X - 55} 24 Td (${pdfEscape(`Page ${pageNum} of ${totalPages}`)}) Tj ET`,
      ];
      return [...ops, ...footerOps].join("\n");
    });

    // Assemble PDF objects:
    // 1 = Catalog, 2 = Pages, 3 = F1 Helvetica, 4 = F2 Helvetica-Bold,
    // 5.. = pairs of (Page obj, Content stream obj)
    const objects: string[] = [];
    const pageObjIds: number[] = [];
    const firstPageObjId = 5;
    for (let i = 0; i < renderedPages.length; i++) {
      pageObjIds.push(firstPageObjId + i * 2);
    }

    objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${renderedPages.length} >>\nendobj\n`);
    objects.push("3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n");
    objects.push("4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n");

    renderedPages.forEach((stream, i) => {
      const pageId = firstPageObjId + i * 2;
      const streamId = pageId + 1;
      objects.push(
        `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${streamId} 0 R >>\nendobj\n`,
      );
      objects.push(`${streamId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`);
    });

    const header = "%PDF-1.4\n";
    let body = "";
    const offsets: number[] = [0];
    let currentOffset = header.length;
    for (const obj of objects) {
      offsets.push(currentOffset);
      body += obj;
      currentOffset += obj.length;
    }

    const xrefOffset = currentOffset;
    let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i < offsets.length; i++) {
      xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
    }
    const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

    const fullText = header + body + xref + trailer;
    const bytes = new Uint8Array(fullText.length);
    for (let i = 0; i < fullText.length; i++) {
      bytes[i] = fullText.charCodeAt(i) & 0xff;
    }
    return new Blob([bytes], { type: "application/pdf" });
  }
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function safeSlug(name: unknown, fallback: string): string {
  const s = toPdfAscii(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || fallback;
}

export function downloadPatientDossierPdf(patientId: string, data: Record<string, unknown>) {
  const profile = (data.profile ?? {}) as Record<string, unknown>;
  const authUser = (data.authUser ?? null) as Record<string, unknown> | null;
  const restriction = (data.restriction ?? { status: "active" }) as Record<string, unknown>;
  const wallet = (data.wallet ?? null) as Record<string, unknown> | null;
  const walletTxs = (data.walletTransactions as Array<Record<string, unknown>> | undefined) ?? [];
  const consultations = (data.consultations as Array<Record<string, unknown>> | undefined) ?? [];
  const walkEarn = (data.walkEarn ?? {}) as {
    balance?: Record<string, unknown> | null;
    dailyLogs?: Array<Record<string, unknown>>;
    withdrawals?: Array<Record<string, unknown>>;
  };
  const aiLogs = (data.aiLogs as Array<Record<string, unknown>> | undefined) ?? [];
  const consents = (data.consents as Array<Record<string, unknown>> | undefined) ?? [];
  const favorites = (data.favorites as Array<Record<string, unknown>> | undefined) ?? [];
  const supportTickets = (data.supportTickets as Array<Record<string, unknown>> | undefined) ?? [];
  const locationLogs = (data.locationLogs as Array<Record<string, unknown>> | undefined) ?? [];
  const auditLogs = (data.auditLogs as Array<Record<string, unknown>> | undefined) ?? [];
  const records = (data.records as Array<Record<string, unknown>> | undefined) ?? [];
  const prescriptions = (data.prescriptions as Array<Record<string, unknown>> | undefined) ?? [];
  const recordsLocked = Boolean(data.recordsLocked);

  const fullName = toPdfAscii(profile.full_name || "Patient");
  const doc = new PdfDocBuilder(`MedLive Complete Patient Dossier - ${fullName} (${patientId})`);

  doc.addTitleBanner(
    "MedLive Control Center - Complete Person Report",
    fullName,
    `Patient ID: ${patientId}   |   Status: ${toPdfAscii(restriction.status ?? "active")}   |   Phone: ${toPdfAscii(profile.phone ?? authUser?.phone ?? "-")}`,
  );

  doc.addKpiStrip([
    { label: "Wallet Balance", value: fmtMoney(wallet?.balance_paise ?? 0) },
    { label: "Consultations", value: String(consultations.length) },
    { label: "Walk&Earn Coins", value: String(Number(walkEarn.balance?.coin_balance ?? 0)) },
    { label: "CareCore AI Logs", value: String(aiLogs.length) },
  ]);

  doc.addSectionHeading("1. Identity, Auth & Contact Details");
  doc.addKeyValueRows([
    ["Full Name", fullName],
    ["Patient ID", patientId],
    ["Email Address", toPdfAscii(authUser?.email ?? "-")],
    ["Email Verified At", fmtDt(authUser?.email_confirmed_at)],
    ["Phone Number", toPdfAscii(profile.phone ?? authUser?.phone ?? "-")],
    ["Date of Birth", toPdfAscii(profile.date_of_birth ?? "-")],
    ["Locality / City", toPdfAscii(profile.locality ?? "-")],
    ["Preferred Language", toPdfAscii(profile.preferred_language ?? "en")],
    ["Account Status", toPdfAscii(restriction.status ?? "active")],
    ["Restriction Reason", toPdfAscii(restriction.reason ?? "-")],
    ["Profile Created", fmtDt(profile.created_at)],
    ["Last Updated", fmtDt(profile.updated_at)],
    ["Last Sign-In", fmtDt(authUser?.last_sign_in_at)],
  ]);

  doc.addSectionHeading(`2. MedLive Wallet & Transactions (${walletTxs.length})`);
  doc.addKeyValueRows([
    ["Current Balance", fmtMoney(wallet?.balance_paise ?? 0)],
    ["Wallet Updated At", fmtDt(wallet?.updated_at)],
  ]);
  if (walletTxs.length === 0) {
    doc.addNoticeBox("No wallet transactions recorded for this patient.");
  } else {
    for (const tx of walletTxs) {
      doc.addRecordCard(
        `${toPdfAscii(tx.entry_type ?? "entry").toUpperCase()}  -  ${fmtMoney(tx.amount_paise)}`,
        fmtDt(tx.created_at),
        [
          ["Description", toPdfAscii(tx.description ?? "-")],
          ["Balance After", fmtMoney(tx.balance_after_paise)],
          ["Consultation ID", toPdfAscii(tx.consultation_id ?? "-")],
        ],
      );
    }
  }

  doc.addSectionHeading(`3. Consultation History (${consultations.length})`);
  if (consultations.length === 0) {
    doc.addNoticeBox("No consultations recorded for this patient.");
  } else {
    for (const c of consultations) {
      const pGps = c.patient_live_latitude != null && c.patient_live_longitude != null
        ? `${Number(c.patient_live_latitude).toFixed(5)}, ${Number(c.patient_live_longitude).toFixed(5)}`
        : "Not recorded";
      const dGps = c.doctor_live_latitude != null && c.doctor_live_longitude != null
        ? `${Number(c.doctor_live_latitude).toFixed(5)}, ${Number(c.doctor_live_longitude).toFixed(5)}`
        : "Not recorded";
      doc.addRecordCard(
        `${toPdfAscii(c.specialty || "General Medicine")} (${toPdfAscii(c.request_type || "standard")}) - ${toPdfAscii(c.status)}`,
        `ID: ${toPdfAscii(c.id)}   |   Created: ${fmtDt(c.created_at)}`,
        [
          ["Payment Status", `${toPdfAscii(c.payment_status ?? "-")} (${fmtMoney(c.patient_price_paise)})`],
          ["Assigned Doctor ID", toPdfAscii(c.doctor_id ?? "-")],
          ["Patient Locality / GPS", `${toPdfAscii(c.patient_locality ?? "-")} | Live GPS: ${pGps}`],
          ["Doctor Live GPS", dGps],
          ["Symptoms Summary", toPdfAscii(c.symptoms_summary ?? "-")],
          ["Accepted / Completed", `Accepted: ${fmtDt(c.accepted_at)}  |  Completed: ${fmtDt(c.completed_at)}`],
        ],
      );
    }
  }

  doc.addSectionHeading(`4. Prescriptions (${recordsLocked ? "Locked" : prescriptions.length})`);
  if (recordsLocked) {
    doc.addNoticeBox("Restricted clinical prescriptions were omitted. Request the exact prescription through Governance, Medical Access Requests, and obtain second-administrator approval before exporting.");
  } else if (prescriptions.length === 0) {
    doc.addNoticeBox("No prescriptions issued to this patient.");
  } else {
    for (const rx of prescriptions) {
      const meds = Array.isArray(rx.medicines)
        ? (rx.medicines as Array<Record<string, unknown>>).map((m) => `${toPdfAscii(m.name)} (${toPdfAscii(m.dose)}, ${toPdfAscii(m.frequency)}, ${toPdfAscii(m.duration)})`).join("; ")
        : "-";
      doc.addRecordCard(
        `Diagnosis: ${toPdfAscii(rx.diagnosis || "Prescription")} [${toPdfAscii(rx.status ?? "draft")}]`,
        `Rx ID: ${toPdfAscii(rx.id)}   |   Created: ${fmtDt(rx.created_at)}`,
        [
          ["Medicines", meds],
          ["Instructions", toPdfAscii(rx.instructions ?? "-")],
          ["Follow-up Date", toPdfAscii(rx.follow_up_on ?? "-")],
          ["Signed At / PDF", `${fmtDt(rx.signed_at)} | ${toPdfAscii(rx.pdf_storage_path ?? "-")}`],
        ],
      );
    }
  }

  doc.addSectionHeading(`5. Medical Vault Documents (${recordsLocked ? "Locked" : records.length})`);
  if (recordsLocked) {
    doc.addNoticeBox("Restricted Medical Vault files were omitted. Request each required file through Governance, Medical Access Requests, and obtain second-administrator approval before exporting.");
  } else if (records.length === 0) {
    doc.addNoticeBox("No medical vault documents uploaded.");
  } else {
    for (const rec of records) {
      doc.addRecordCard(
        `${toPdfAscii(rec.title || rec.file_name || "Medical Document")} (${toPdfAscii(rec.record_type ?? "-")})`,
        fmtDt(rec.created_at),
        [
          ["File Name", toPdfAscii(rec.file_name ?? "-")],
          ["MIME Type", toPdfAscii(rec.mime_type ?? "-")],
          ["Storage Path", toPdfAscii(rec.storage_path ?? "-")],
        ],
      );
    }
  }

  const dailyLogs = walkEarn.dailyLogs ?? [];
  const walkWithdrawals = walkEarn.withdrawals ?? [];
  doc.addSectionHeading(`6. Walk & Earn Activity (${dailyLogs.length} Daily Logs, ${walkWithdrawals.length} Withdrawals)`);
  doc.addKeyValueRows([
    ["Current Coin Balance", String(Number(walkEarn.balance?.coin_balance ?? 0))],
    ["Total Steps Credited", String(Number(walkEarn.balance?.lifetime_steps ?? walkEarn.balance?.total_steps ?? 0))],
    ["Lifetime Coins Earned", String(Number(walkEarn.balance?.lifetime_coins ?? 0))],
  ]);
  for (const log of dailyLogs.slice(0, 60)) {
    doc.addRecordCard(
      `Date: ${toPdfAscii(log.activity_date ?? "-")} - ${toPdfAscii(log.steps ?? 0)} steps`,
      null,
      [["Coins Credited", toPdfAscii(log.coins_earned ?? log.coins_credited ?? 0)], ["Updated", fmtDt(log.updated_at ?? log.created_at)]],
    );
  }
  for (const w of walkWithdrawals) {
    doc.addRecordCard(
      `Walk&Earn Payout: ${fmtMoney(w.amount_paise)} (${toPdfAscii(w.status)})`,
      fmtDt(w.created_at),
      [
        ["Method / Dest", `${toPdfAscii(w.method ?? "-")} -> ${toPdfAscii(w.destination ?? w.upi_id ?? "-")}`],
        ["Coins Redeemed", toPdfAscii(w.coins_redeemed ?? "-")],
      ],
    );
  }

  doc.addSectionHeading(`7. CareCore AI Logs (${aiLogs.length})`);
  if (aiLogs.length === 0) {
    doc.addNoticeBox("No CareCore AI logs recorded.");
  } else {
    for (const ai of aiLogs) {
      doc.addRecordCard(
        `Specialty: ${toPdfAscii(ai.detected_specialty ?? "General Medicine")} | Urgency: ${toPdfAscii(ai.urgency_level ?? "routine")}`,
        fmtDt(ai.created_at),
        [
          ["Patient Prompt", toPdfAscii(ai.user_prompt ?? "-")],
          ["AI Guidance", toPdfAscii(ai.ai_response ?? "-")],
        ],
      );
    }
  }

  doc.addSectionHeading(`8. Live Call Location Checkpoints (${locationLogs.length})`);
  if (locationLogs.length === 0) {
    doc.addNoticeBox("No call/consulting GPS location logs recorded yet.");
  } else {
    for (const l of locationLogs) {
      const coordinates = l.latitude != null && l.longitude != null
        ? `${Number(l.latitude).toFixed(6)}, ${Number(l.longitude).toFixed(6)}`
        : "Not recorded";
      doc.addRecordCard(
        `Stage: ${toPdfAscii(l.event_stage ?? "-")} | ${coordinates}`,
        fmtDt(l.captured_at),
        [
          ["Consultation ID", toPdfAscii(l.consultation_id ?? "-")],
          ["Accuracy / Locality", `+/-${l.accuracy_meters != null ? Math.round(Number(l.accuracy_meters)) : "-"}m | ${toPdfAscii(l.locality ?? "-")}`],
        ],
      );
    }
  }

  doc.addSectionHeading("9. Consents, Favorites, Support & Admin Audit");
  doc.addKeyValueRows([
    ["Favorite Doctors Count", String(favorites.length)],
    ["Privacy Consent Events", String(consents.length)],
    ["Support Tickets", String(supportTickets.length)],
    ["Admin Audit Entries", String(auditLogs.length)],
  ]);
  for (const c of consents) {
    doc.addRecordCard(`Consent: ${toPdfAscii(c.consent_type ?? c.document_type ?? "terms")} v${toPdfAscii(c.version ?? "-")}`, fmtDt(c.accepted_at ?? c.created_at), [
      ["Accepted", toPdfAscii(c.accepted ?? true)],
    ]);
  }
  for (const st of supportTickets) {
    doc.addRecordCard(`Ticket [${toPdfAscii(st.status ?? "open")}]: ${toPdfAscii(st.subject ?? "-")}`, fmtDt(st.created_at), [
      ["Category", toPdfAscii(st.category ?? "-")],
      ["Message", toPdfAscii(st.message ?? "-")],
    ]);
  }
  for (const au of auditLogs) {
    doc.addRecordCard(`Audit: ${toPdfAscii(au.action ?? "-")} (${toPdfAscii(au.result ?? "-")})`, fmtDt(au.created_at), [
      ["Admin", `${toPdfAscii(au.admin_email ?? "-")} (${toPdfAscii(au.admin_role ?? "-")})`],
      ["Reason", toPdfAscii(au.reason ?? "-")],
    ]);
  }

  const blob = doc.buildBlob();
  triggerDownload(blob, `medlive-patient-${safeSlug(fullName, "record")}-${patientId.slice(0, 8)}.pdf`);
}

export function downloadDoctorDossierPdf(doctorId: string, data: Record<string, unknown>) {
  const profile = (data.profile ?? {}) as Record<string, unknown>;
  const authUser = (data.authUser ?? null) as Record<string, unknown> | null;
  const restriction = (data.restriction ?? { status: "active" }) as Record<string, unknown>;
  const perf = (data.performance ?? {}) as Record<string, unknown>;
  const walletSummary = (data.walletSummary ?? {}) as Record<string, unknown>;
  const payoutBank = (data.payoutBankDetails ?? null) as Record<string, unknown> | null;
  const specialties = (data.specialties as Array<Record<string, unknown>> | undefined) ?? [];
  const serviceAreas = (data.serviceAreas as Array<Record<string, unknown>> | undefined) ?? [];
  const availabilitySlots = (data.availabilitySlots as Array<Record<string, unknown>> | undefined) ?? [];
  const credentials = (data.credentials as Array<Record<string, unknown>> | undefined) ?? [];
  const consultations = (data.consultations as Array<Record<string, unknown>> | undefined) ?? [];
  const clinicalNotes = (data.clinicalNotes as Array<Record<string, unknown>> | undefined) ?? [];
  const prescriptions = (data.prescriptions as Array<Record<string, unknown>> | undefined) ?? [];
  const ledger = (data.ledger as Array<Record<string, unknown>> | undefined) ?? [];
  const withdrawals = (data.withdrawals as Array<Record<string, unknown>> | undefined) ?? [];
  const locationLogs = (data.locationLogs as Array<Record<string, unknown>> | undefined) ?? [];
  const supportTickets = (data.supportTickets as Array<Record<string, unknown>> | undefined) ?? [];
  const moderationReports = (data.moderationReports as Array<Record<string, unknown>> | undefined) ?? [];
  const auditLogs = (data.auditLogs as Array<Record<string, unknown>> | undefined) ?? [];
  const recordsLocked = Boolean(data.recordsLocked);

  const fullName = `Dr. ${toPdfAscii(profile.full_name || "Doctor")}`;
  const doc = new PdfDocBuilder(`MedLive Complete Doctor Dossier - ${fullName} (${doctorId})`);

  doc.addTitleBanner(
    "MedLive Control Center - Complete Clinician Dossier",
    fullName,
    `Doctor ID: ${doctorId}   |   Verification: ${toPdfAscii(profile.verification_status ?? "pending")}`,
  );

  doc.addKpiStrip([
    { label: "Total Earned", value: fmtMoney(walletSummary.total_earned_paise ?? 0) },
    { label: "Est. Available", value: fmtMoney(walletSummary.available_estimated_paise ?? 0) },
    { label: "Completed", value: String(Number(perf.completedCount ?? 0)) },
    { label: "Acceptance Rate", value: `${Number(perf.acceptanceRatePct ?? 100)}%` },
  ]);

  doc.addSectionHeading("1. Identity, Auth & Operational Status");
  doc.addKeyValueRows([
    ["Full Name", fullName],
    ["Doctor ID", doctorId],
    ["Email Address", toPdfAscii(authUser?.email ?? "-")],
    ["Email Verified At", fmtDt(authUser?.email_confirmed_at)],
    ["Verification Status", toPdfAscii(profile.verification_status ?? "pending")],
    ["Online / Accepting Calls", profile.is_accepting_requests ? "Online / Accepting" : "Offline"],
    ["Max Concurrent Calls", toPdfAscii(profile.max_concurrent_consultations ?? 2)],
    ["Operational Account Hold", `${toPdfAscii(restriction.status ?? "active")} (${toPdfAscii(restriction.reason ?? "None")})`],
    ["Profile Created", fmtDt(profile.created_at)],
    ["Last Updated", fmtDt(profile.updated_at)],
    ["Last Sign-In", fmtDt(authUser?.last_sign_in_at)],
  ]);

  doc.addSectionHeading("2. Medical Practice, Bio & Specialties");
  doc.addKeyValueRows([
    ["Professional Credentials", "Exact-resource review required"],
    ["Years of Experience", `${toPdfAscii(profile.years_experience ?? 0)} years`],
    ["Signature On File", profile.signature_encrypted ? "Encrypted" : "Legacy or not migrated"],
    ["Clinical Bio", toPdfAscii(profile.bio ?? "-")],
    ["Specialties", specialties.length > 0 ? specialties.map((s) => toPdfAscii(s.specialty ?? s.name ?? "-")).join(", ") : "-"],
    ["Cancellations", String(Number(perf.cancellationCount ?? 0))],
  ]);

  doc.addSectionHeading(`3. Clinic Service Areas (${serviceAreas.length}) & Weekly Availability (${availabilitySlots.length})`);
  if (serviceAreas.length === 0) {
    doc.addNoticeBox("No clinic service areas saved.");
  } else {
    for (const sa of serviceAreas) {
      doc.addRecordCard(
        `${toPdfAscii(sa.locality ?? "-")}, ${toPdfAscii(sa.city ?? "-")} (${toPdfAscii(sa.state ?? "-")})`,
        null,
        [
          ["Coverage Radius", `${toPdfAscii(sa.radius_km ?? "-")} km`],
          ["Coordinates", `${toPdfAscii(sa.latitude ?? "-")}, ${toPdfAscii(sa.longitude ?? "-")}`],
        ],
      );
    }
  }
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  for (const av of availabilitySlots) {
    const dayIdx = Number(av.weekday ?? 0);
    doc.addRecordCard(
      `${dayNames[dayIdx] ?? `Day ${dayIdx}`}: ${toPdfAscii(av.start_time ?? "-")} to ${toPdfAscii(av.end_time ?? "-")}`,
      null,
      [["Enabled", av.is_enabled ? "Yes" : "No"], ["Timezone", toPdfAscii(av.timezone ?? "Asia/Kolkata")]],
    );
  }

  doc.addSectionHeading(`4. Verification Credentials (${credentials.length})`);
  if (credentials.length === 0) {
    doc.addNoticeBox("No medical credentials uploaded.");
  } else {
    for (const cr of credentials) {
      doc.addRecordCard(
        "Professional credential",
        fmtDt(cr.submitted_at),
        [
          ["Review Status", toPdfAscii(cr.review_status ?? "submitted")],
          ["Reviewed At", fmtDt(cr.reviewed_at)],
          ["Encrypted Metadata", cr.metadata_encrypted ? "Yes" : "No"],
          ["Encrypted File", cr.file_encrypted ? "Yes" : "No"],
        ],
      );
    }
  }

  doc.addSectionHeading(`5. Payout Profile, Earnings Ledger (${ledger.length}) & Withdrawals (${withdrawals.length})`);
  doc.addKeyValueRows([
    ["Total Earned", fmtMoney(walletSummary.total_earned_paise ?? 0)],
    ["Withdrawn / Pending", fmtMoney(walletSummary.withdrawn_or_pending_paise ?? 0)],
    ["Estimated Available", fmtMoney(walletSummary.available_estimated_paise ?? 0)],
    ["Saved Beneficiary", toPdfAscii(payoutBank?.beneficiary_name ?? "-")],
    ["Bank / IFSC / Account", payoutBank ? `${toPdfAscii(payoutBank.bank_name ?? "-")} | ${toPdfAscii(payoutBank.ifsc_code ?? "-")} | ${toPdfAscii(payoutBank.account_number_masked ?? "-")}` : "-"],
    ["Saved UPI ID", toPdfAscii(payoutBank?.upi_id ?? "-")],
  ]);
  for (const w of withdrawals) {
    doc.addRecordCard(
      `Withdrawal: ${fmtMoney(w.amount_paise)} [${toPdfAscii(w.status ?? "pending").toUpperCase()}]`,
      `Requested: ${fmtDt(w.requested_at)} | Reviewed: ${fmtDt(w.reviewed_at)}`,
      [
        ["Method / Dest", `${toPdfAscii(w.method ?? "-")} | ${toPdfAscii(w.upi_id ?? w.bank_name ?? "-")}`],
        ["Transfer Ref / Note", `${toPdfAscii(w.transfer_reference ?? "-")} | ${toPdfAscii(w.admin_note ?? "-")}`],
      ],
    );
  }
  for (const le of ledger) {
    doc.addRecordCard(
      `${toPdfAscii(le.entry_type ?? "entry").toUpperCase()} - ${fmtMoney(le.amount_paise)}`,
      fmtDt(le.created_at),
      [
        ["Consultation ID", toPdfAscii(le.consultation_id ?? "-")],
        ["Notes", toPdfAscii(le.description ?? "-")],
      ],
    );
  }

  doc.addSectionHeading(`6. Consultation History (${consultations.length})`);
  if (consultations.length === 0) {
    doc.addNoticeBox("No consultations assigned to this doctor.");
  } else {
    for (const c of consultations) {
      const pGps = c.patient_live_latitude != null && c.patient_live_longitude != null
        ? `${Number(c.patient_live_latitude).toFixed(5)}, ${Number(c.patient_live_longitude).toFixed(5)}`
        : "Not recorded";
      const dGps = c.doctor_live_latitude != null && c.doctor_live_longitude != null
        ? `${Number(c.doctor_live_latitude).toFixed(5)}, ${Number(c.doctor_live_longitude).toFixed(5)}`
        : "Not recorded";
      doc.addRecordCard(
        `Patient: ${toPdfAscii(c.patient_display_name ?? c.patient_id ?? "-")} | ${toPdfAscii(c.specialty ?? "General")} (${toPdfAscii(c.status)})`,
        `ID: ${toPdfAscii(c.id)}   |   Created: ${fmtDt(c.created_at)}`,
        [
          ["Doctor Share / Payment", `${fmtMoney(c.doctor_entitlement_paise)} | ${toPdfAscii(c.payment_status ?? "-")}`],
          ["Patient Locality / GPS", `${toPdfAscii(c.patient_locality ?? "-")} | GPS: ${pGps}`],
          ["Doctor Live GPS", dGps],
          ["Symptoms", toPdfAscii(c.symptoms_summary ?? "-")],
          ["Accepted / Completed", `${fmtDt(c.accepted_at)} -> ${fmtDt(c.completed_at)}`],
        ],
      );
    }
  }

  doc.addSectionHeading(`7. Clinical Notes (${recordsLocked ? "Locked" : clinicalNotes.length}) & Prescriptions (${recordsLocked ? "Locked" : prescriptions.length})`);
  if (recordsLocked) {
    doc.addNoticeBox("Restricted clinical notes and prescriptions were omitted. Request each required resource through Governance, Medical Access Requests, and obtain second-administrator approval before exporting.");
  } else {
    for (const n of clinicalNotes) {
      doc.addRecordCard(
        `SOAP Clinical Note (Consultation ${toPdfAscii(String(n.consultation_id ?? "").slice(0, 8))})`,
        fmtDt(n.created_at),
        [
          ["Subjective", toPdfAscii(n.subjective ?? "-")],
          ["Objective", toPdfAscii(n.objective ?? "-")],
          ["Assessment", toPdfAscii(n.assessment ?? "-")],
          ["Plan", toPdfAscii(n.plan ?? "-")],
        ],
      );
    }
    for (const rx of prescriptions) {
      const meds = Array.isArray(rx.medicines)
        ? (rx.medicines as Array<Record<string, unknown>>).map((m) => `${toPdfAscii(m.name)} (${toPdfAscii(m.dose)}, ${toPdfAscii(m.frequency)}, ${toPdfAscii(m.duration)})`).join("; ")
        : "-";
      doc.addRecordCard(
        `Rx Diagnosis: ${toPdfAscii(rx.diagnosis || "Prescription")} [${toPdfAscii(rx.status ?? "draft")}]`,
        fmtDt(rx.created_at),
        [
          ["Patient ID", toPdfAscii(rx.patient_id ?? "-")],
          ["Medicines", meds],
          ["Instructions / Follow-up", `${toPdfAscii(rx.instructions ?? "-")} | Follow-up: ${toPdfAscii(rx.follow_up_on ?? "-")}`],
        ],
      );
    }
  }

  doc.addSectionHeading(`8. Live Call Location Checkpoints (${locationLogs.length})`);
  if (locationLogs.length === 0) {
    doc.addNoticeBox("No call/consulting GPS location logs recorded yet for this doctor.");
  } else {
    for (const l of locationLogs) {
      const coordinates = l.latitude != null && l.longitude != null
        ? `${Number(l.latitude).toFixed(6)}, ${Number(l.longitude).toFixed(6)}`
        : "Not recorded";
      doc.addRecordCard(
        `Stage: ${toPdfAscii(l.event_stage ?? "-")} | ${coordinates}`,
        fmtDt(l.captured_at),
        [
          ["Consultation ID", toPdfAscii(l.consultation_id ?? "-")],
          ["Accuracy", `+/-${l.accuracy_meters != null ? Math.round(Number(l.accuracy_meters)) : "-"}m`],
        ],
      );
    }
  }

  doc.addSectionHeading("9. Support Tickets, Moderation Reports & Admin Audit Trail");
  for (const st of supportTickets) {
    doc.addRecordCard(`Support [${toPdfAscii(st.status ?? "open")}]: ${toPdfAscii(st.subject ?? "-")}`, fmtDt(st.created_at), [
      ["Category", toPdfAscii(st.category ?? "-")],
      ["Message", toPdfAscii(st.message ?? "-")],
    ]);
  }
  for (const mr of moderationReports) {
    doc.addRecordCard(`Moderation Report [${toPdfAscii(mr.status ?? "open")}]`, fmtDt(mr.created_at), [
      ["Reason / Notes", toPdfAscii(mr.reason ?? mr.summary ?? "-")],
    ]);
  }
  for (const au of auditLogs) {
    doc.addRecordCard(`Audit: ${toPdfAscii(au.action ?? "-")} (${toPdfAscii(au.result ?? "-")})`, fmtDt(au.created_at), [
      ["Admin", `${toPdfAscii(au.admin_email ?? "-")} (${toPdfAscii(au.admin_role ?? "-")})`],
      ["Reason", toPdfAscii(au.reason ?? "-")],
    ]);
  }

  const blob = doc.buildBlob();
  triggerDownload(blob, `medlive-doctor-${safeSlug(fullName, "dossier")}-${doctorId.slice(0, 8)}.pdf`);
}
