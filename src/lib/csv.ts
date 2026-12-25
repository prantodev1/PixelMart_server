const FORMULA_TRIGGER = /^\s*[=+\-@]|^[\t\r]/;

export interface OrderCsvRow {
  orderNumber: string;
  createdAt: Date | string;
  buyerName: string;
  buyerEmail: string;
  paymentStatus: string;
  orderStatus: string;
  itemCount: number;
  items: string;
  subtotal: number;
  discountAmount: number;
  totalAmount: number;
  currency: string;
}

/**
 * Neutralizes spreadsheet formula injection and applies RFC 4180 quoting.
 * Numbers are emitted verbatim so negative amounts remain numeric for spreadsheets.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  if (typeof value === "boolean") return value ? "true" : "false";

  let text = String(value);
  if (FORMULA_TRIGGER.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers, ...rows].map((row) => row.map(sanitizeCsvCell).join(","));
  // UTF-8 BOM keeps currency symbols and names readable when opened in Excel.
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function formatIsoDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

export function buildOrdersCsv(orders: OrderCsvRow[]): string {
  return toCsv(
    [
      "Order Number",
      "Created At (UTC)",
      "Buyer Name",
      "Buyer Email",
      "Payment Status",
      "Order Status",
      "Item Count",
      "Items",
      "Subtotal (USD)",
      "Discount (USD)",
      "Total (USD)",
      "Currency",
    ],
    orders.map((order) => [
      order.orderNumber,
      formatIsoDate(order.createdAt),
      order.buyerName,
      order.buyerEmail,
      order.paymentStatus,
      order.orderStatus,
      order.itemCount,
      order.items,
      order.subtotal,
      order.discountAmount,
      order.totalAmount,
      String(order.currency || "usd").toUpperCase(),
    ])
  );
}
