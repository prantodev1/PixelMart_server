/**
 * Dependency-free payment invoice PDF renderer.
 *
 * Produces a valid PDF 1.4 document (A4, print friendly) using only
 * non-sensitive order/payment fields. Full card numbers, gateway secrets and
 * internal credentials must never be passed into this renderer.
 */

export interface PaymentInvoiceCustomer {
  name: string;
  email: string;
  phone?: string;
  billingAddress?: string;
}

export interface PaymentInvoiceItem {
  title: string;
  quantity: number;
  unitPrice: number;
  subtotal?: number;
}

export interface PaymentInvoicePayment {
  method?: string;
  provider?: string;
  status: string;
  paymentDate?: Date | string | null;
  paymentTime?: string;
  transactionId?: string;
  paymentIntentId?: string;
  gatewayReferenceId?: string;
  cardBrand?: string;
  cardLast4?: string;
  paidAmount?: number;
}

export interface PaymentInvoiceVerification {
  transaction?: string;
  order?: string;
  gatewayStatus?: string;
  verificationSource?: string;
  validatedAt?: Date | string | null;
}

export interface PaymentInvoiceRefund {
  status?: string;
  transactionId?: string;
}

export interface PaymentInvoiceBusiness {
  name: string;
  address: string;
  supportEmail: string;
  supportPhone?: string;
}

export interface PaymentInvoiceData {
  invoiceNumber: string;
  invoiceGeneratedAt: Date;
  orderNumber: string;
  orderId?: string;
  orderDate: Date | string;
  currency: string;
  customer: PaymentInvoiceCustomer;
  items: PaymentInvoiceItem[];
  subtotal: number;
  discount: number;
  tax: number;
  shipping: number;
  total: number;
  payment: PaymentInvoicePayment;
  verification: PaymentInvoiceVerification;
  refund?: PaymentInvoiceRefund;
  business: PaymentInvoiceBusiness;
}

export const PAYMENT_STATUS_LABELS: Record<string, string> = {
  paid: "PAID",
  pending: "PENDING",
  failed: "FAILED",
  cancelled: "CANCELLED",
  refunded: "REFUNDED",
};

type Rgb = [number, number, number];

const BRAND: Rgb = [33, 150, 243];
const BRAND_DARK: Rgb = [17, 24, 39];
const INK: Rgb = [31, 41, 55];
const MUTED: Rgb = [107, 114, 128];
const BORDER: Rgb = [229, 231, 235];
const CARD_BG: Rgb = [249, 250, 251];
const TABLE_HEAD_BG: Rgb = [243, 244, 246];
const WHITE: Rgb = [255, 255, 255];
const GREEN_TEXT: Rgb = [21, 128, 61];
const GREEN_BG: Rgb = [236, 253, 245];
const GREEN_BORDER: Rgb = [134, 239, 172];
const AMBER_TEXT: Rgb = [180, 83, 9];
const AMBER_BG: Rgb = [255, 251, 235];
const AMBER_BORDER: Rgb = [253, 230, 138];
const RED_TEXT: Rgb = [185, 28, 28];
const RED_BG: Rgb = [254, 242, 242];
const RED_BORDER: Rgb = [254, 202, 202];
const PURPLE_TEXT: Rgb = [109, 40, 217];
const PURPLE_BG: Rgb = [245, 243, 255];
const PURPLE_BORDER: Rgb = [221, 214, 254];
const GRAY_TEXT: Rgb = [75, 85, 99];
const GRAY_BG: Rgb = [243, 244, 246];
const GRAY_BORDER: Rgb = [209, 213, 219];

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 42;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const FOOTER_TOP = PAGE_HEIGHT - 40;
const BODY_BOTTOM = FOOTER_TOP - 10;

// Approximate Helvetica glyph widths (in em) for reliable wrapping/alignment.
function glyphWidth(char: string, bold: boolean): number {
  const code = char.charCodeAt(0);
  if (code === 32) return 0.278;
  if ("ijlI.,:;'|!".includes(char)) return 0.278;
  if ("ftr()[]{}-/\\\"".includes(char)) return 0.333;
  if ("mwMW".includes(char)) return bold ? 0.889 : 0.833;
  if (char >= "0" && char <= "9") return 0.556;
  if (char >= "A" && char <= "Z") {
    if ("IJ".includes(char)) return bold ? 0.333 : 0.278;
    if ("MW".includes(char)) return 0.944;
    return bold ? 0.722 : 0.667;
  }
  if (char >= "a" && char <= "z") {
    if ("ijlt".includes(char)) return 0.278;
    if ("frt".includes(char)) return bold ? 0.389 : 0.333;
    if ("mw".includes(char)) return bold ? 0.833 : 0.722;
    return bold ? 0.556 : 0.5;
  }
  return 0.556;
}

export function measureText(text: string, size: number, bold = false): number {
  let width = 0;
  for (const char of cleanText(text)) {
    width += glyphWidth(char, bold) * size;
  }
  return width;
}

function cleanText(value: unknown): string {
  if (value === null || value === undefined) return "";
  const normalized = String(value)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2022/g, "-")
    .replace(/\u00a0/g, " ")
    .replace(/\t/g, " ");
  let result = "";
  for (const char of normalized) {
    const code = char.charCodeAt(0);
    if (code === 10 || (code >= 32 && code <= 255)) {
      result += char;
    } else {
      result += "?";
    }
  }
  return result;
}

function escapePdfText(value: string): string {
  return cleanText(value)
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function num(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return String(Math.round(value * 100) / 100);
}

function colorOp(color: Rgb, stroke = false): string {
  return `${num(color[0] / 255)} ${num(color[1] / 255)} ${num(color[2] / 255)} ${stroke ? "RG" : "rg"}`;
}

export function wrapText(text: string, maxWidth: number, size: number, bold = false): string[] {
  const normalized = cleanText(text);
  const paragraphs = normalized.split("\n");
  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    if (paragraph.trim() === "") {
      lines.push("");
      continue;
    }
    const words = paragraph.split(/\s+/).filter(Boolean);
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measureText(candidate, size, bold) <= maxWidth || !current) {
        if (!current && measureText(word, size, bold) > maxWidth) {
          let chunk = "";
          for (const char of word) {
            if (measureText(chunk + char, size, bold) > maxWidth && chunk) {
              lines.push(chunk);
              chunk = char;
            } else {
              chunk += char;
            }
          }
          current = chunk;
        } else {
          current = candidate;
        }
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }

  return lines.length > 0 ? lines : [""];
}

export function truncateText(text: string, maxWidth: number, size: number, bold = false): string {
  const value = cleanText(text);
  if (measureText(value, size, bold) <= maxWidth) return value;
  let result = value;
  while (result.length > 1 && measureText(`${result}...`, size, bold) > maxWidth) {
    result = result.slice(0, -1);
  }
  return `${result}...`;
}

export function normalizeCurrency(value: unknown): string {
  const raw = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(raw) ? raw : "USD";
}

export function formatCurrency(amount: unknown, currency: unknown): string {
  const numeric = Number(amount);
  const safeAmount = Number.isFinite(numeric) ? numeric : 0;
  const code = normalizeCurrency(currency);
  const fractionDigits = code === "JPY" ? 0 : 2;
  let formatted: string;
  try {
    formatted = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(safeAmount);
  } catch {
    formatted = safeAmount.toFixed(fractionDigits);
  }
  const symbols: Record<string, string> = {
    USD: "$",
    EUR: "EUR ",
    GBP: "GBP ",
    JPY: "JPY ",
    CAD: "CA$",
    AUD: "A$",
    INR: "INR ",
    BDT: "BDT ",
  };
  const prefix = symbols[code] ?? `${code} `;
  return `${prefix}${formatted} ${code}`;
}

function toDate(value: Date | string | null | undefined): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

export function formatInvoiceDate(value: Date | string | null | undefined): string {
  const date = toDate(value);
  if (!date) return "Not available";
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  return `${months[date.getUTCMonth()]} ${String(date.getUTCDate()).padStart(2, "0")}, ${date.getUTCFullYear()}`;
}

export function formatInvoiceDateShort(value: Date | string | null | undefined): string {
  const date = toDate(value);
  if (!date) return "Not available";
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  return `${String(date.getUTCDate()).padStart(2, "0")} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

export function formatInvoiceTime(value: Date | string | null | undefined): string {
  const date = toDate(value);
  if (!date) return "Not available";
  return `${String(date.getUTCHours()).padStart(2, "0")}:${String(
    date.getUTCMinutes()
  ).padStart(2, "0")}:${String(date.getUTCSeconds()).padStart(2, "0")} UTC`;
}

export function formatInvoiceDateTime(value: Date | string | null | undefined): string {
  const date = toDate(value);
  if (!date) return "Not available";
  return `${formatInvoiceDate(date)} ${formatInvoiceTime(date)}`;
}

function normalizeStatus(value: unknown): string {
  const raw = String(value ?? "").trim().toLowerCase();
  if (raw === "paid" || raw === "succeeded" || raw === "complete") return "paid";
  if (raw === "pending" || raw === "processing" || raw === "open") return "pending";
  if (raw === "refunded" || raw === "partially_refunded") return "refunded";
  if (raw === "failed" || raw === "expired") return "failed";
  if (raw === "cancelled" || raw === "canceled") return "cancelled";
  return raw || "pending";
}

function statusLabel(value: unknown): string {
  const normalized = normalizeStatus(value);
  return PAYMENT_STATUS_LABELS[normalized] ?? normalized.toUpperCase();
}

interface StatusPalette {
  fg: Rgb;
  bg: Rgb;
  border: Rgb;
}

function statusPalette(value: unknown): StatusPalette {
  switch (normalizeStatus(value)) {
    case "paid":
      return { fg: GREEN_TEXT, bg: GREEN_BG, border: GREEN_BORDER };
    case "failed":
      return { fg: RED_TEXT, bg: RED_BG, border: RED_BORDER };
    case "refunded":
      return { fg: PURPLE_TEXT, bg: PURPLE_BG, border: PURPLE_BORDER };
    case "cancelled":
      return { fg: GRAY_TEXT, bg: GRAY_BG, border: GRAY_BORDER };
    default:
      return { fg: AMBER_TEXT, bg: AMBER_BG, border: AMBER_BORDER };
  }
}

function statusTextColor(value: unknown): Rgb {
  return statusPalette(value).fg;
}

function displayValue(value: unknown, fallback = "Not available"): string {
  if (value === null || value === undefined) return fallback;
  const text = String(value).trim();
  return text || fallback;
}

function formatCardBrand(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "Not available";
  return raw
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function formatLast4(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "Not available";
  // Only ever accept exactly 4 digits so a full card number cannot leak.
  if (!/^\d{4}$/.test(raw)) return "Not available";
  return `**** ${raw}`;
}

interface PdfPage {
  ops: string[];
}

interface TextLine {
  text: string;
  size: number;
  bold: boolean;
  color: Rgb;
  height: number;
}

interface FieldCell {
  label: string;
  value: string;
  valueColor?: Rgb;
  bold?: boolean;
}

class PdfBuilder {
  pages: PdfPage[] = [];
  cursorY = MARGIN;
  invoiceNumber = "";

  constructor(invoiceNumber: string) {
    this.invoiceNumber = invoiceNumber;
  }

  addPage(firstPage: boolean): void {
    this.pages.push({ ops: [] });
    if (firstPage) {
      this.drawFirstPageHeader();
    } else {
      this.drawContinuationHeader();
    }
  }

  get ops(): string[] {
    return this.pages[this.pages.length - 1].ops;
  }

  ensureSpace(height: number): void {
    if (this.cursorY + height > BODY_BOTTOM) {
      this.addPage(false);
    }
  }

  textAt(
    ops: string[],
    rawText: string,
    x: number,
    topY: number,
    size: number,
    bold = false,
    color: Rgb = INK,
    align: "left" | "right" | "center" = "left"
  ): void {
    const text = cleanText(rawText);
    let drawX = x;
    if (align === "right") {
      drawX = x - measureText(text, size, bold);
    } else if (align === "center") {
      drawX = x - measureText(text, size, bold) / 2;
    }
    const pdfY = PAGE_HEIGHT - topY;
    ops.push(
      `BT ${colorOp(color)} /${bold ? "F2" : "F1"} ${num(size)} Tf 1 0 0 1 ${num(drawX)} ${num(pdfY)} Tm (${escapePdfText(text)}) Tj ET`
    );
  }

  rect(
    x: number,
    topY: number,
    width: number,
    height: number,
    fill: Rgb | null,
    stroke: Rgb | null = null,
    lineWidth = 0.8
  ): void {
    const pdfY = PAGE_HEIGHT - topY - height;
    this.ops.push("q");
    if (fill) this.ops.push(colorOp(fill));
    if (stroke) this.ops.push(`${colorOp(stroke, true)} ${num(lineWidth)} w`);
    this.ops.push(
      `${num(x)} ${num(pdfY)} ${num(width)} ${num(height)} re ${fill && stroke ? "B" : fill ? "f" : "S"} Q`
    );
  }

  roundedRect(
    x: number,
    topY: number,
    width: number,
    height: number,
    radius: number,
    fill: Rgb | null,
    stroke: Rgb | null = null,
    lineWidth = 0.8
  ): void {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2));
    const y = PAGE_HEIGHT - topY - height;
    const c = r * 0.5523;
    const path = [
      `${num(x + r)} ${num(y)} m`,
      `${num(x + width - r)} ${num(y)} l`,
      `${num(x + width - r + c)} ${num(y)} ${num(x + width)} ${num(y + r - c)} ${num(x + width)} ${num(y + r)} c`,
      `${num(x + width)} ${num(y + height - r)} l`,
      `${num(x + width)} ${num(y + height - r + c)} ${num(x + width - r + c)} ${num(y + height)} ${num(x + width - r)} ${num(y + height)} c`,
      `${num(x + r)} ${num(y + height)} l`,
      `${num(x + r - c)} ${num(y + height)} ${num(x)} ${num(y + height - r + c)} ${num(x)} ${num(y + height - r)} c`,
      `${num(x)} ${num(y + r)} l`,
      `${num(x)} ${num(y + r - c)} ${num(x + r - c)} ${num(y)} ${num(x + r)} ${num(y)} c`,
      "h",
    ].join(" ");
    this.ops.push(`q ${colorOp(fill ?? WHITE)}${stroke ? ` ${colorOp(stroke, true)} ${num(lineWidth)} w` : ""} ${path} ${stroke ? "B" : "f"} Q`);
  }

  line(x1: number, y1: number, x2: number, y2: number, color: Rgb = BORDER, width = 0.8): void {
    this.ops.push(
      `q ${colorOp(color, true)} ${num(width)} w ${num(x1)} ${num(PAGE_HEIGHT - y1)} m ${num(x2)} ${num(
        PAGE_HEIGHT - y2
      )} l S Q`
    );
  }

  drawBrand(x: number, topY: number, size = 21): void {
    const first = "Pixel";
    const second = "Mart";
    this.textAt(this.ops, first, x, topY, size, true, BRAND_DARK);
    this.textAt(this.ops, second, x + measureText(first, size, true), topY, size, true, BRAND);
  }

  rightLabelValue(label: string, value: string, rightX: number, topY: number, size = 9.2): void {
    const safeValue = truncateText(value, CONTENT_WIDTH * 0.55, size);
    const valueWidth = measureText(safeValue, size, false);
    this.textAt(this.ops, safeValue, rightX, topY, size, false, INK, "right");
    this.textAt(this.ops, label, rightX - valueWidth - 3, topY, size, true, INK, "right");
  }

  drawStatusPill(label: string, x: number, topY: number, palette: StatusPalette): number {
    const size = 8.2;
    const paddingX = 12;
    const height = 21;
    const width = measureText(label, size, true) + paddingX * 2;
    this.roundedRect(x, topY, width, height, height / 2, palette.bg, palette.border, 0.8);
    this.textAt(this.ops, label, x + width / 2, topY + 14, size, true, palette.fg, "center");
    return width;
  }

  private drawFirstPageHeader(): void {
    this.cursorY = 44;
  }

  private drawContinuationHeader(): void {
    this.drawBrand(MARGIN, 38, 14);
    this.textAt(
      this.ops,
      `Payment Invoice ${this.invoiceNumber} (continued)`,
      PAGE_WIDTH - MARGIN,
      38,
      8.5,
      false,
      MUTED,
      "right"
    );
    this.line(MARGIN, 50, PAGE_WIDTH - MARGIN, 50, BORDER, 0.8);
    this.cursorY = 72;
  }
}

function addFooter(builder: PdfBuilder, data: PaymentInvoiceData): void {
  const totalPages = builder.pages.length;
  const generated = formatInvoiceDateShort(data.invoiceGeneratedAt);
  builder.pages.forEach((page, index) => {
    const ops = page.ops;
    ops.push(
      `q ${colorOp(BORDER, true)} 0.8 w ${num(MARGIN)} ${num(PAGE_HEIGHT - FOOTER_TOP)} m ${num(
        PAGE_WIDTH - MARGIN
      )} ${num(PAGE_HEIGHT - FOOTER_TOP)} l S Q`
    );
    builder.textAt(
      ops,
      `Order ${data.orderNumber}  |  Invoice ${data.invoiceNumber}  |  Generated ${generated}`,
      MARGIN,
      FOOTER_TOP + 14,
      7.2,
      false,
      MUTED
    );
    builder.textAt(
      ops,
      `Page ${index + 1} of ${totalPages}`,
      PAGE_WIDTH - MARGIN,
      FOOTER_TOP + 14,
      7.2,
      false,
      MUTED,
      "right"
    );
  });
}

function assemblePdf(pages: PdfPage[], metadata: { title: string; author: string; subject: string }): Buffer {
  const objects: string[] = [];
  const pageEntries: Array<{ pageId: number; contentId: number; stream: string }> = [];
  let nextId = 5;

  for (const page of pages) {
    const pageId = nextId++;
    const contentId = nextId++;
    pageEntries.push({ pageId, contentId, stream: page.ops.join("\n") });
  }

  const pageIdsRef = pageEntries.map((entry) => `${entry.pageId} 0 R`).join(" ");
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIdsRef}] /Count ${pageEntries.length} >>`;
  objects[3] =
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] =
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";

  for (const entry of pageEntries) {
    objects[entry.pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(PAGE_WIDTH)} ${num(PAGE_HEIGHT)}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${entry.contentId} 0 R >>`;
    const streamBuffer = Buffer.from(entry.stream, "latin1");
    objects[entry.contentId] =
      `<< /Length ${streamBuffer.length} >>\nstream\n${entry.stream}\nendstream`;
  }

  const infoId = nextId++;
  objects[infoId] =
    `<< /Title (${escapePdfText(metadata.title)}) /Author (${escapePdfText(
      metadata.author
    )}) /Subject (${escapePdfText(metadata.subject)}) /Creator (PixelMart Payment Invoice Generator) >>`;

  let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = [0];
  for (let id = 1; id < nextId; id += 1) {
    offsets[id] = Buffer.byteLength(pdf, "latin1");
    pdf += `${id} 0 obj\n${objects[id] ?? "<< >>"}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${nextId}\n`;
  pdf += "0000000000 65535 f \n";
  for (let id = 1; id < nextId; id += 1) {
    pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${nextId} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

function expandCardRows(
  rows: Array<{ text: string; size: number; bold: boolean; color: Rgb; height: number }>,
  width: number
): TextLine[] {
  const lines: TextLine[] = [];
  for (const row of rows) {
    const wrapped = wrapText(row.text, width, row.size, row.bold);
    wrapped.forEach((text, index) => {
      lines.push({
        text,
        size: row.size,
        bold: row.bold,
        color: row.color,
        height: index === 0 ? row.height : row.size + 4,
      });
    });
  }
  return lines;
}

function drawTwoInfoCards(
  builder: PdfBuilder,
  left: { title: string; lines: TextLine[] },
  right: { title: string; lines: TextLine[] }
): void {
  const gap = 16;
  const cardWidth = (CONTENT_WIDTH - gap) / 2;
  const titleBlock = 34;
  const leftHeight = titleBlock + left.lines.reduce((sum, line) => sum + line.height, 0) + 12;
  const rightHeight = titleBlock + right.lines.reduce((sum, line) => sum + line.height, 0) + 12;
  const cardHeight = Math.max(leftHeight, rightHeight, 112);
  builder.ensureSpace(cardHeight + 12);
  const top = builder.cursorY;
  const cards = [
    { x: MARGIN, title: left.title, lines: left.lines },
    { x: MARGIN + cardWidth + gap, title: right.title, lines: right.lines },
  ];
  for (const card of cards) {
    builder.roundedRect(card.x, top, cardWidth, cardHeight, 10, CARD_BG, BORDER, 0.8);
    builder.textAt(builder.ops, card.title, card.x + 14, top + 22, 7.5, true, MUTED);
    let y = top + 43;
    for (const line of card.lines) {
      builder.textAt(builder.ops, line.text, card.x + 14, y, line.size, line.bold, line.color);
      y += line.height;
    }
  }
  builder.cursorY = top + cardHeight + 22;
}

function drawFieldCard(
  builder: PdfBuilder,
  title: string,
  fields: FieldCell[],
  columns: number
): void {
  if (fields.length === 0) return;
  const paddingX = 14;
  const innerWidth = CONTENT_WIDTH - paddingX * 2;
  const colWidth = innerWidth / columns;
  const rows: Array<Array<{ cell: FieldCell; lines: string[] }>> = [];
  for (let index = 0; index < fields.length; index += columns) {
    rows.push(
      fields.slice(index, index + columns).map((cell) => ({
        cell,
        lines: wrapText(cell.value, colWidth - 12, 8.7, cell.bold),
      }))
    );
  }
  const rowHeights = rows.map((row) => {
    const maxLines = Math.max(...row.map((entry) => entry.lines.length), 1);
    return 15 + maxLines * 11 + 7;
  });
  const cardHeight = 36 + rowHeights.reduce((sum, height) => sum + height, 0) + 10;
  builder.ensureSpace(cardHeight + 10);
  const top = builder.cursorY;
  builder.roundedRect(MARGIN, top, CONTENT_WIDTH, cardHeight, 9, CARD_BG, BORDER, 0.8);
  builder.textAt(builder.ops, title.toUpperCase(), MARGIN + paddingX, top + 21, 8.2, true, BRAND);

  let y = top + 38;
  rows.forEach((row, rowIndex) => {
    row.forEach((entry, colIndex) => {
      const x = MARGIN + paddingX + colIndex * colWidth;
      builder.textAt(builder.ops, entry.cell.label.toUpperCase(), x, y, 6.8, true, MUTED);
      entry.lines.forEach((line, lineIndex) => {
        builder.textAt(
          builder.ops,
          line,
          x,
          y + 13 + lineIndex * 11,
          8.7,
          entry.cell.bold,
          entry.cell.valueColor ?? INK
        );
      });
    });
    y += rowHeights[rowIndex];
  });
  builder.cursorY = top + cardHeight + 14;
}

export function buildPaymentInvoiceData(data: PaymentInvoiceData): PaymentInvoiceData {
  return data;
}

export function generatePaymentInvoicePdf(input: PaymentInvoiceData): Buffer {
  const data: PaymentInvoiceData = {
    ...input,
    invoiceNumber: displayValue(input.invoiceNumber, "INV-UNKNOWN"),
    orderNumber: displayValue(input.orderNumber, "UNKNOWN"),
    currency: normalizeCurrency(input.currency),
    items: input.items.length > 0 ? input.items : [],
    customer: {
      name: displayValue(input.customer?.name, "Customer"),
      email: displayValue(input.customer?.email, "Not available"),
      phone: input.customer?.phone || "",
      billingAddress: input.customer?.billingAddress || "",
    },
    payment: {
      ...input.payment,
      status: normalizeStatus(input.payment?.status),
    },
    verification: input.verification ?? {},
    refund: input.refund ?? {},
    business: input.business,
  };

  const refundStatus = data.refund?.status || "none";
  const effectiveStatus =
    refundStatus === "refunded" || data.payment.status === "refunded"
      ? "refunded"
      : data.payment.status;
  const badgeLabel = statusLabel(effectiveStatus);
  const palette = statusPalette(effectiveStatus);
  const verificationDate = toDate(data.verification.validatedAt);
  const paymentDate = toDate(data.payment.paymentDate) ?? verificationDate;
  const paymentTime = data.payment.paymentTime || formatInvoiceTime(paymentDate);
  const paidAmount = Number.isFinite(Number(data.payment.paidAmount))
    ? Number(data.payment.paidAmount)
    : data.total;
  const cardBrand = formatCardBrand(data.payment.cardBrand);
  const cardMask = formatLast4(data.payment.cardLast4);
  const cardSummary =
    [cardBrand === "Not available" ? "" : cardBrand, cardMask === "Not available" ? "" : cardMask]
      .filter(Boolean)
      .join(" ");
  const headerPaidDate =
    effectiveStatus === "paid" || effectiveStatus === "refunded"
      ? formatInvoiceDateShort(paymentDate)
      : formatInvoiceDateShort(data.orderDate);

  const builder = new PdfBuilder(data.invoiceNumber);
  builder.addPage(true);

  // Header: brand + status pill on the left, invoice meta on the right.
  builder.drawBrand(MARGIN, 54, 21);
  builder.drawStatusPill(badgeLabel, MARGIN, 68, palette);

  const headerTx =
    data.payment.paymentIntentId || data.payment.transactionId || "Not available";
  builder.rightLabelValue("Invoice #:", data.invoiceNumber, PAGE_WIDTH - MARGIN, 42, 9.4);
  builder.rightLabelValue(
    effectiveStatus === "paid" || effectiveStatus === "refunded" ? "Paid on:" : "Order date:",
    headerPaidDate,
    PAGE_WIDTH - MARGIN,
    58,
    9.4
  );
  builder.rightLabelValue(
    "Transaction ID:",
    headerTx,
    PAGE_WIDTH - MARGIN,
    74,
    9.4
  );
  builder.rightLabelValue("Order ID:", data.orderNumber, PAGE_WIDTH - MARGIN, 90, 9.4);
  builder.line(MARGIN, 112, PAGE_WIDTH - MARGIN, 112, BORDER, 0.8);
  builder.cursorY = 128;

  // Two info cards: billed-to customer and payment details.
  const cardWidth = (CONTENT_WIDTH - 16) / 2;
  const cardInnerWidth = cardWidth - 28;
  const leftLines = expandCardRows(
    [
      {
        text: data.customer.name,
        size: 10.8,
        bold: true,
        color: INK,
        height: 15,
      },
      {
        text: `Email: ${displayValue(data.customer.email)}`,
        size: 9.1,
        bold: false,
        color: MUTED,
        height: 13,
      },
      {
        text: `Phone: ${displayValue(data.customer.phone, "Not provided")}`,
        size: 9.1,
        bold: false,
        color: MUTED,
        height: 13,
      },
      {
        text: `Address: ${displayValue(data.customer.billingAddress, "Not provided")}`,
        size: 9.1,
        bold: false,
        color: MUTED,
        height: 13,
      },
    ],
    cardInnerWidth
  );

  const rightLines = expandCardRows(
    [
      {
        text: displayValue(data.payment.provider),
        size: 10.8,
        bold: true,
        color: INK,
        height: 15,
      },
      {
        text: `Status: ${statusLabel(effectiveStatus)}`,
        size: 9.1,
        bold: false,
        color: palette.fg,
        height: 13,
      },
      {
        text: `Method: ${displayValue(data.payment.method)}`,
        size: 9.1,
        bold: false,
        color: MUTED,
        height: 13,
      },
      {
        text: `Card: ${cardSummary || "Not available"}`,
        size: 9.1,
        bold: false,
        color: MUTED,
        height: 13,
      },
      {
        text: `Gateway Ref: ${displayValue(data.payment.gatewayReferenceId)}`,
        size: 9.1,
        bold: false,
        color: MUTED,
        height: 13,
      },
    ],
    cardInnerWidth
  );

  drawTwoInfoCards(
    builder,
    { title: "BILLED TO", lines: leftLines },
    { title: "PAYMENT DETAILS", lines: rightLines }
  );

  // Items table
  const colIndexX = MARGIN + 12;
  const colQtyRight = MARGIN + 350;
  const colUnitRight = MARGIN + 445;
  const colAmountRight = PAGE_WIDTH - MARGIN - 12;
  const descMaxWidth = colQtyRight - colIndexX - 62;

  const drawTableHeader = (): void => {
    builder.rect(MARGIN, builder.cursorY, CONTENT_WIDTH, 26, TABLE_HEAD_BG);
    const y = builder.cursorY + 16.5;
    builder.textAt(builder.ops, "PRODUCT / SERVICE", colIndexX, y, 7.7, true, MUTED);
    builder.textAt(builder.ops, "QTY", colQtyRight, y, 7.7, true, MUTED, "right");
    builder.textAt(builder.ops, "UNIT PRICE", colUnitRight, y, 7.7, true, MUTED, "right");
    builder.textAt(builder.ops, "AMOUNT", colAmountRight, y, 7.7, true, MUTED, "right");
    builder.cursorY += 30;
  };

  builder.ensureSpace(70);
  drawTableHeader();

  if (data.items.length === 0) {
    builder.textAt(builder.ops, "No line items recorded for this order.", colIndexX, builder.cursorY + 10, 9, false, MUTED);
    builder.cursorY += 26;
  }

  data.items.forEach((item) => {
    const quantity = Number.isFinite(Number(item.quantity)) && Number(item.quantity) > 0
      ? Number(item.quantity)
      : 1;
    const unitPrice = Number.isFinite(Number(item.unitPrice)) ? Number(item.unitPrice) : 0;
    const lineTotal = Number.isFinite(Number(item.subtotal))
      ? Number(item.subtotal)
      : unitPrice * quantity;
    const titleLines = wrapText(displayValue(item.title, "Product"), descMaxWidth, 9.4, true);
    const rowHeight = Math.max(34, titleLines.length * 12 + 18);

    if (builder.cursorY + rowHeight > BODY_BOTTOM) {
      builder.addPage(false);
      drawTableHeader();
    }

    const rowTop = builder.cursorY;
    titleLines.forEach((line, lineIndex) => {
      builder.textAt(builder.ops, line, colIndexX, rowTop + 14 + lineIndex * 12, 9.4, true, INK);
    });
    builder.textAt(builder.ops, String(quantity), colQtyRight, rowTop + 14, 8.8, false, INK, "right");
    builder.textAt(
      builder.ops,
      formatCurrency(unitPrice, data.currency),
      colUnitRight,
      rowTop + 14,
      8.8,
      false,
      INK,
      "right"
    );
    builder.textAt(
      builder.ops,
      formatCurrency(lineTotal, data.currency),
      colAmountRight,
      rowTop + 14,
      9.2,
      true,
      INK,
      "right"
    );
    builder.line(MARGIN, rowTop + rowHeight - 2, PAGE_WIDTH - MARGIN, rowTop + rowHeight - 2, BORDER, 0.5);
    builder.cursorY = rowTop + rowHeight;
  });

  builder.cursorY += 18;

  // Totals card (right aligned)
  const totalsWidth = 228;
  const totalsX = PAGE_WIDTH - MARGIN - totalsWidth;
  const totalsRows: Array<{ label: string; value: string }> = [
    { label: "Subtotal", value: formatCurrency(data.subtotal, data.currency) },
    { label: "Discount", value: `-${formatCurrency(data.discount, data.currency)}` },
    { label: "Tax / VAT", value: formatCurrency(data.tax, data.currency) },
    { label: "Shipping Cost", value: formatCurrency(data.shipping, data.currency) },
  ];
  const totalsHeight = 16 + totalsRows.length * 17 + 14 + 34 + 12;
  builder.ensureSpace(totalsHeight + 8);
  const totalsTop = builder.cursorY;
  builder.roundedRect(totalsX, totalsTop, totalsWidth, totalsHeight, 10, CARD_BG, BORDER, 0.8);
  let totalsY = totalsTop + 21;
  for (const row of totalsRows) {
    builder.textAt(builder.ops, row.label, totalsX + 14, totalsY, 8.9, false, MUTED);
    builder.textAt(builder.ops, row.value, totalsX + totalsWidth - 14, totalsY, 8.9, false, INK, "right");
    totalsY += 17;
  }
  builder.line(
    totalsX + 14,
    totalsY - 4,
    totalsX + totalsWidth - 14,
    totalsY - 4,
    BORDER,
    0.8
  );
  totalsY += 17;
  const totalLabelText =
    effectiveStatus === "paid" || effectiveStatus === "refunded" ? "Total paid" : "Total amount";
  builder.textAt(builder.ops, totalLabelText, totalsX + 14, totalsY + 2, 10.8, true, BRAND);
  builder.textAt(
    builder.ops,
    formatCurrency(data.total, data.currency),
    totalsX + totalsWidth - 14,
    totalsY + 2,
    11.8,
    true,
    BRAND,
    "right"
  );
  builder.cursorY = totalsTop + totalsHeight + 22;

  // Complete payment information grid
  const paymentFields: FieldCell[] = [
    { label: "Payment Method", value: displayValue(data.payment.method) },
    { label: "Payment Provider / Gateway", value: displayValue(data.payment.provider) },
    {
      label: "Payment Status",
      value: statusLabel(effectiveStatus),
      valueColor: statusTextColor(effectiveStatus),
      bold: true,
    },
    {
      label: "Payment Date (UTC)",
      value: paymentDate ? formatInvoiceDate(paymentDate) : "Not available",
    },
    { label: "Payment Time (UTC)", value: paymentTime },
    { label: "Transaction ID", value: displayValue(data.payment.transactionId) },
    { label: "Payment Intent ID", value: displayValue(data.payment.paymentIntentId) },
    { label: "Gateway Reference ID", value: displayValue(data.payment.gatewayReferenceId) },
    { label: "Card Brand", value: cardBrand },
    { label: "Masked Card Number", value: cardMask },
    { label: "Currency", value: data.currency },
    { label: "Paid Amount", value: formatCurrency(paidAmount, data.currency) },
  ];
  drawFieldCard(builder, "Payment Information", paymentFields, 3);

  // Transaction verification summary
  const verificationFields: FieldCell[] = [
    {
      label: "Transaction",
      value: displayValue(data.verification.transaction ?? data.payment.transactionId),
    },
    { label: "Order", value: displayValue(data.verification.order ?? data.orderNumber) },
    {
      label: "Gateway Status",
      value: displayValue(data.verification.gatewayStatus, statusLabel(effectiveStatus)),
      valueColor: statusTextColor(effectiveStatus),
      bold: true,
    },
    {
      label: "Verification Source",
      value: displayValue(data.verification.verificationSource, "Database record"),
    },
    {
      label: "Validated At",
      value: verificationDate ? formatInvoiceDateTime(verificationDate) : "Not available",
    },
  ];
  drawFieldCard(builder, "Transaction Verification Details", verificationFields, 2);

  // Additional information
  const refundLabel =
    refundStatus === "refunded"
      ? "Refunded"
      : refundStatus === "pending"
        ? "Refund pending"
        : refundStatus === "failed"
          ? "Refund failed"
          : "Not applicable";
  const supportContact = [data.business.supportEmail, data.business.supportPhone]
    .filter((part) => Boolean(part && part.trim()))
    .join(" | ");
  const additionalFields: FieldCell[] = [
    { label: "Invoice Number", value: data.invoiceNumber },
    { label: "Invoice Generated Date", value: formatInvoiceDate(data.invoiceGeneratedAt) },
    { label: "Refund Status", value: refundLabel },
  ];
  if (refundStatus !== "none" && refundStatus !== "not_applicable") {
    additionalFields.push({
      label: "Refund Transaction ID",
      value: displayValue(data.refund?.transactionId),
    });
  }
  additionalFields.push(
    { label: "Customer Support", value: displayValue(supportContact) },
    { label: "Business Name", value: displayValue(data.business.name, "PixelMart") },
    { label: "Business Address", value: displayValue(data.business.address) }
  );
  drawFieldCard(builder, "Additional Information", additionalFields, 2);

  builder.ensureSpace(18);
  builder.textAt(
    builder.ops,
    "This document contains no full card numbers, secret keys, or webhook credentials.",
    MARGIN,
    builder.cursorY + 4,
    7.2,
    false,
    MUTED
  );

  addFooter(builder, data);

  return assemblePdf(builder.pages, {
    title: `Payment Invoice ${data.invoiceNumber} - Order ${data.orderNumber}`,
    author: data.business.name || "PixelMart",
    subject: `Payment receipt for order ${data.orderNumber}`,
  });
}

// Common aliases kept for callers/tests that refer to this as the payment PDF generator.
export const buildPaymentPdf = generatePaymentInvoicePdf;
export const buildInvoicePdf = generatePaymentInvoicePdf;
export const generatePaymentPdf = generatePaymentInvoicePdf;
