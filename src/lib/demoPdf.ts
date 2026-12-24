const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 54;
const CONTENT_W = PAGE_W - MARGIN * 2;

type RGB = [number, number, number];

function hex(value: string): RGB {
  const clean = value.replace("#", "");
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function rgbText(color: RGB): string {
  return color.map((part) => part.toFixed(3)).join(" ");
}

const COLORS = {
  ink: hex("#0F172A"),
  slate: hex("#475569"),
  muted: hex("#64748B"),
  indigo: hex("#4F46E5"),
  indigoSoft: hex("#EEF2FF"),
  border: hex("#E2E8F0"),
  surface: hex("#F8FAFC"),
  white: hex("#FFFFFF"),
  emerald: hex("#059669"),
};

export interface DemoPdfInput {
  title: string;
  assetContent: string;
  shortDescription?: string;
  fullDescription?: string;
  categorySlug?: string;
  tags?: readonly string[];
  highlights?: readonly string[];
  slug?: string;
  fileName?: string;
}

export interface PreviewImage {
  data: Buffer;
  width: number;
  height: number;
}

export interface DemoPdfOptions {
  previewImage?: PreviewImage | null;
}

export function parseJpegDimensions(
  data: Buffer
): { width: number; height: number } | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) {
    return null;
  }
  let offset = 2;
  while (offset + 4 <= data.length) {
    if (data[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = data[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = data.readUInt16BE(offset + 2);
    if (length < 2) break;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      if (offset + 9 > data.length) break;
      const height = data.readUInt16BE(offset + 5);
      const width = data.readUInt16BE(offset + 7);
      if (width > 0 && height > 0) {
        return { width, height };
      }
      break;
    }
    offset += 2 + length;
  }
  return null;
}

export function buildPreviewImage(data: Buffer): PreviewImage | null {
  const dimensions = parseJpegDimensions(data);
  if (!dimensions) return null;
  return { data, ...dimensions };
}

function escapePdfText(value: string): string {
  return value
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function estimateTextWidth(value: string, size: number, bold: boolean): number {
  return value.length * size * (bold ? 0.56 : 0.5);
}

function wrapText(
  value: string,
  maxWidth: number,
  size: number,
  bold: boolean
): string[] {
  const maxChars = Math.max(8, Math.floor(maxWidth / (size * (bold ? 0.56 : 0.5))));
  const paragraphs = value.split(/\r?\n/);
  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of words) {
      if (!current) {
        current = word;
      } else if (`${current} ${word}`.length <= maxChars) {
        current = `${current} ${word}`;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }

  return lines.length > 0 ? lines : [""];
}

interface TextOptions {
  size?: number;
  bold?: boolean;
  color?: RGB;
  align?: "left" | "right" | "center";
}

class PdfBuilder {
  private pages: string[][] = [];
  private ops: string[] = [];
  private previewImage: PreviewImage | null;

  constructor(options: DemoPdfOptions = {}) {
    this.previewImage = options.previewImage ?? null;
  }

  addPage(): void {
    if (this.ops.length > 0) {
      this.pages.push(this.ops);
    }
    this.ops = [];
  }

  text(x: number, yTop: number, value: string, options: TextOptions = {}): void {
    const { size = 11, bold = false, color = COLORS.ink, align = "left" } = options;
    const clean = escapePdfText(value);
    let drawX = x;
    if (align !== "left") {
      const width = estimateTextWidth(value, size, bold);
      drawX = align === "right" ? x - width : x - width / 2;
    }
    const baseline = PAGE_H - yTop - size;
    this.ops.push(
      `BT ${rgbText(color)} rg /${bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${drawX.toFixed(2)} ${baseline.toFixed(2)} Tm (${clean}) Tj ET`
    );
  }

  paragraph(
    x: number,
    yTop: number,
    value: string,
    options: TextOptions & { maxWidth?: number; lineHeight?: number } = {}
  ): number {
    const { size = 11, bold = false, color = COLORS.slate, maxWidth = CONTENT_W, lineHeight } = options;
    const lines = wrapText(value, maxWidth, size, bold);
    const step = lineHeight ?? Math.round(size * 1.45);
    let y = yTop;
    for (const line of lines) {
      this.text(x, y, line, { size, bold, color });
      y += step;
    }
    return y;
  }

  rect(
    x: number,
    yTop: number,
    width: number,
    height: number,
    fill: RGB,
    options: { stroke?: RGB; strokeWidth?: number } = {}
  ): void {
    const y = PAGE_H - yTop - height;
    this.ops.push(`${rgbText(fill)} rg ${x} ${y} ${width} ${height} re f`);
    if (options.stroke) {
      this.ops.push(
        `${rgbText(options.stroke)} RG ${options.strokeWidth ?? 0.8} w ${x} ${y} ${width} ${height} re S`
      );
    }
  }

  line(
    x1: number,
    y1Top: number,
    x2: number,
    y2Top: number,
    color: RGB = COLORS.border,
    width = 0.8
  ): void {
    this.ops.push(
      `${rgbText(color)} RG ${width} w ${x1} ${PAGE_H - y1Top} m ${x2} ${PAGE_H - y2Top} l S`
    );
  }

  drawImage(x: number, yTop: number, width: number, height: number): void {
    const y = PAGE_H - yTop - height;
    this.ops.push(`q ${width} 0 0 ${height} ${x} ${y} cm /Im1 Do Q`);
  }

  private appendFooters(totalPages: number, footerLabel: string): string[][] {
    return this.pages.map((pageOps, index) => {
      const y = 752;
      const footer: string[] = [];
      const prev = this.ops;
      this.ops = footer;
      this.line(MARGIN, y - 8, PAGE_W - MARGIN, y - 8, COLORS.border, 0.8);
      this.text(MARGIN, y, footerLabel, { size: 8.5, color: COLORS.muted });
      this.text(PAGE_W - MARGIN, y, `Page ${index + 1} of ${totalPages}`, {
        size: 8.5,
        color: COLORS.muted,
        align: "right",
      });
      this.ops = prev;
      return [...pageOps, ...footer];
    });
  }

  toBuffer(footerLabel: string): Buffer {
    if (this.ops.length > 0) {
      this.pages.push(this.ops);
      this.ops = [];
    }
    const pages = this.appendFooters(this.pages.length, footerLabel);
    const hasImage = Boolean(this.previewImage);
    const pageStart = hasImage ? 6 : 5;

    const objects: Buffer[] = [];
    const addObject = (body: string | Buffer): void => {
      objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, "ascii"));
    };

    const kids = pages
      .map((_, index) => `${pageStart + index * 2} 0 R`)
      .join(" ");

    addObject("<< /Type /Catalog /Pages 2 0 R >>");
    addObject(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
    addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");

    if (this.previewImage) {
      const image = this.previewImage;
      const header = Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.data.length} >>\nstream\n`,
        "ascii"
      );
      const footer = Buffer.from("\nendstream", "ascii");
      addObject(Buffer.concat([header, image.data, footer]));
    }

    pages.forEach((pageOps, index) => {
      const content = `${pageOps.join("\n")}\n`;
      const contentBuffer = Buffer.from(content, "ascii");
      const resources = hasImage
        ? "<< /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /Im1 5 0 R >> >>"
        : "<< /Font << /F1 3 0 R /F2 4 0 R >> >>";
      addObject(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources ${resources} /Contents ${pageStart + index * 2 + 1} 0 R >>`
      );
      addObject(
        Buffer.concat([
          Buffer.from(`<< /Length ${contentBuffer.length} >>\nstream\n`, "ascii"),
          contentBuffer,
          Buffer.from("endstream", "ascii"),
        ])
      );
    });

    const chunks: Buffer[] = [];
    let offset = 0;
    const push = (chunk: Buffer | string): void => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "ascii");
      chunks.push(buffer);
      offset += buffer.length;
    };

    push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    const offsets: number[] = [];
    objects.forEach((body, index) => {
      offsets.push(offset);
      push(`${index + 1} 0 obj\n`);
      push(body);
      push("\nendobj\n");
    });

    const xrefOffset = offset;
    push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
    for (const objOffset of offsets) {
      push(`${String(objOffset).padStart(10, "0")} 00000 n \n`);
    }
    push(
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
    );

    return Buffer.concat(chunks);
  }
}

function buildCoverPage(builder: PdfBuilder, demo: DemoPdfInput, options: DemoPdfOptions): void {
  builder.addPage();
  builder.rect(0, 0, PAGE_W, 8, COLORS.indigo);

  builder.text(MARGIN, 38, "Pixel", { size: 15, bold: true, color: COLORS.ink });
  const pixelWidth = estimateTextWidth("Pixel", 15, true);
  builder.text(MARGIN + pixelWidth, 38, "Mart", { size: 15, bold: true, color: COLORS.indigo });
  builder.text(PAGE_W - MARGIN, 42, "DIGITAL ASSET", {
    size: 9,
    bold: true,
    color: COLORS.muted,
    align: "right",
  });

  const titleY = 96;
  const afterTitle = builder.paragraph(MARGIN, titleY, demo.title, {
    size: 28,
    bold: true,
    color: COLORS.ink,
    lineHeight: 34,
  });

  let y = afterTitle + 8;
  if (demo.shortDescription) {
    y = builder.paragraph(MARGIN, y, demo.shortDescription, {
      size: 12,
      color: COLORS.slate,
      lineHeight: 17,
    });
  }

  const imageTop = Math.max(y + 18, 220);
  const remainingBottom = 730;
  const imageHeight = Math.min(286, Math.max(180, remainingBottom - imageTop - 130));
  if (imageHeight <= 286) {
    drawCoverImageInHeight(builder, options.previewImage ?? null, imageTop, imageHeight);
  }

  let cursor = imageTop + imageHeight + 24;
  builder.text(MARGIN, cursor, "INCLUDED IN THIS DOWNLOAD", {
    size: 9,
    bold: true,
    color: COLORS.indigo,
  });
  cursor += 18;

  const lines = demo.assetContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const bullets = [...lines, ...(demo.highlights ?? []).slice(0, 3)];
  const seen = new Set<string>();
  for (const bullet of bullets) {
    if (seen.has(bullet)) continue;
    seen.add(bullet);
    if (cursor > 724) break;
    builder.rect(MARGIN + 1, cursor + 4, 5, 5, COLORS.indigo);
    const next = builder.paragraph(MARGIN + 16, cursor, bullet, {
      size: 10.5,
      color: COLORS.slate,
      maxWidth: CONTENT_W - 16,
      lineHeight: 15,
    });
    cursor = next + 4;
  }
}

function drawCoverImageInHeight(
  builder: PdfBuilder,
  image: PreviewImage | null,
  top: number,
  height: number
): void {
  const boxX = MARGIN;
  const boxW = CONTENT_W;
  const boxH = height;
  builder.rect(boxX, top, boxW, boxH, hex("#F1F5F9"), { stroke: COLORS.border });

  if (image) {
    const padding = 10;
    const maxW = boxW - padding * 2;
    const maxH = boxH - padding * 2;
    const scale = Math.min(maxW / image.width, maxH / image.height);
    const drawW = image.width * scale;
    const drawH = image.height * scale;
    const drawX = boxX + (boxW - drawW) / 2;
    const drawY = top + (boxH - drawH) / 2;
    builder.drawImage(drawX, drawY, drawW, drawH);
    return;
  }

  builder.rect(boxX + 22, top + 22, 92, boxH - 44, COLORS.white, { stroke: COLORS.border });
  builder.rect(boxX + 30, top + 34, 76, 10, COLORS.indigo);
  for (let i = 0; i < 4; i += 1) {
    builder.rect(boxX + 30, top + 56 + i * 20, 68 - i * 6, 8, hex("#CBD5E1"));
  }
  builder.rect(boxX + 132, top + 22, 170, Math.min(110, boxH - 44), COLORS.white, {
    stroke: COLORS.border,
  });
  builder.rect(boxX + 146, top + 36, 70, 12, hex("#F5C518"));
  builder.rect(boxX + 146, top + 56, 140, 8, hex("#CBD5E1"));
  builder.rect(boxX + 146, top + 72, 120, 8, hex("#CBD5E1"));
  builder.rect(boxX + 222, top + 108, 64, 8, COLORS.indigo);
  builder.rect(boxX + 318, top + 22, 164, Math.min(110, boxH - 44), hex("#111827"));
  builder.rect(boxX + 334, top + 38, 60, 8, hex("#5EEAD4"));
  builder.rect(boxX + 334, top + 56, 112, 8, hex("#475569"));
  builder.rect(boxX + 334, top + 76, 54, 34, hex("#2563EB"));
  builder.rect(boxX + 398, top + 76, 54, 34, hex("#6D28D9"));
  if (boxH > 190) {
    builder.rect(boxX + 132, top + 146, 350, boxH - 168, COLORS.white, {
      stroke: COLORS.border,
    });
    builder.rect(boxX + 148, top + 162, 84, 26, COLORS.indigo);
    builder.rect(boxX + 242, top + 162, 84, 26, hex("#E2E8F0"));
    builder.rect(boxX + 148, top + 202, 318, 10, hex("#CBD5E1"));
    builder.rect(boxX + 148, top + 222, 260, 10, hex("#CBD5E1"));
  }
}

function buildOverviewPage(builder: PdfBuilder, demo: DemoPdfInput): void {
  builder.addPage();
  let y = 58;
  builder.text(MARGIN, y, "OVERVIEW", { size: 9, bold: true, color: COLORS.indigo });
  y += 18;
  builder.text(MARGIN, y, "What's Included", { size: 22, bold: true, color: COLORS.ink });
  y += 40;

  if (demo.fullDescription) {
    y = builder.paragraph(MARGIN, y, demo.fullDescription, {
      size: 10.5,
      color: COLORS.slate,
      lineHeight: 16,
    });
    y += 10;
  }

  builder.line(MARGIN, y, PAGE_W - MARGIN, y, COLORS.border);
  y += 18;

  builder.text(MARGIN, y, "KEY HIGHLIGHTS", { size: 9, bold: true, color: COLORS.indigo });
  y += 18;

  const highlights =
    demo.highlights && demo.highlights.length > 0
      ? demo.highlights
      : demo.assetContent
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);

  for (const highlight of highlights) {
    if (y > 590) break;
    builder.rect(MARGIN, y + 3, 14, 14, COLORS.indigoSoft, { stroke: COLORS.border });
    builder.line(MARGIN + 3.5, y + 10, MARGIN + 6, y + 12.5, COLORS.indigo, 1.4);
    builder.line(MARGIN + 6, y + 12.5, MARGIN + 11, y + 7, COLORS.indigo, 1.4);
    const next = builder.paragraph(MARGIN + 24, y, highlight, {
      size: 10.5,
      color: COLORS.ink,
      maxWidth: CONTENT_W - 24,
      lineHeight: 15,
    });
    y = next + 8;
  }

  const cardTop = Math.max(y + 12, 620);
  const rows: Array<[string, string]> = [
    ["Format", "PDF Digital Asset"],
    [
      "Category",
      (demo.categorySlug ?? "digital-asset")
        .split("-")
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" "),
    ],
    ["File", demo.fileName ?? `${demo.slug ?? "demo"}-demo.pdf`],
    ["Tags", (demo.tags ?? []).slice(0, 6).join(", ") || "Digital Download"],
  ];
  const cardHeight = rows.length * 24 + 24;
  if (cardTop + cardHeight < 730) {
    builder.rect(MARGIN, cardTop, CONTENT_W, cardHeight, COLORS.surface, {
      stroke: COLORS.border,
    });
    rows.forEach(([label, value], index) => {
      const rowY = cardTop + 16 + index * 24;
      builder.text(MARGIN + 16, rowY, label, { size: 9, bold: true, color: COLORS.muted });
      builder.text(MARGIN + 110, rowY, value, { size: 9.5, color: COLORS.ink });
    });
  }
}

function buildGettingStartedPage(builder: PdfBuilder, demo: DemoPdfInput): void {
  builder.addPage();
  let y = 58;
  builder.text(MARGIN, y, "GETTING STARTED", { size: 9, bold: true, color: COLORS.indigo });
  y += 18;
  builder.text(MARGIN, y, "How to Use This Asset", {
    size: 22,
    bold: true,
    color: COLORS.ink,
  });
  y += 40;

  const steps: Array<[string, string]> = [
    ["Open the file", `Keep ${demo.fileName ?? "this PDF"} with your project reference files.`],
    [
      "Review the contents",
      demo.shortDescription ??
        "Read through the included sections before integrating the asset into your project.",
    ],
    [
      "Apply and customize",
      "Adapt the layouts, tokens, and components to match your brand, product, and workflow.",
    ],
  ];

  steps.forEach(([title, description], index) => {
    builder.rect(MARGIN, y, 34, 34, COLORS.indigoSoft, { stroke: COLORS.border });
    builder.text(MARGIN + 12, y + 8, String(index + 1), {
      size: 13,
      bold: true,
      color: COLORS.indigo,
    });
    builder.text(MARGIN + 50, y + 1, title, { size: 12.5, bold: true, color: COLORS.ink });
    y = builder.paragraph(MARGIN + 50, y + 21, description, {
      size: 10,
      color: COLORS.slate,
      maxWidth: CONTENT_W - 50,
      lineHeight: 15,
    });
    y += 20;
  });

  y += 6;
  builder.rect(MARGIN, y, CONTENT_W, 150, COLORS.surface, { stroke: COLORS.border });
  builder.rect(MARGIN, y, 4, 150, COLORS.indigo);
  builder.text(MARGIN + 22, y + 18, "LICENSE", { size: 9, bold: true, color: COLORS.indigo });
  builder.paragraph(
    MARGIN + 22,
    y + 40,
    "Use this digital asset in personal and commercial projects, including unlimited client work. You may not resell, redistribute, or share the original asset file or claim authorship of the source materials.",
    { size: 10, color: COLORS.slate, maxWidth: CONTENT_W - 44, lineHeight: 16 }
  );

  builder.text(MARGIN, 700, "SUPPORT", { size: 9, bold: true, color: COLORS.indigo });
  builder.paragraph(
    MARGIN,
    720,
    "Questions about this asset? Reach out through PixelMart order support and include your order number so we can help quickly.",
    { size: 10, color: COLORS.slate, maxWidth: CONTENT_W, lineHeight: 15 }
  );
}

function buildLuminaDesignSystemPage(builder: PdfBuilder): void {
  builder.addPage();
  let y = 58;
  builder.text(MARGIN, y, "DESIGN SYSTEM", { size: 9, bold: true, color: COLORS.indigo });
  y += 18;
  builder.text(MARGIN, y, "Lumina Foundations", { size: 22, bold: true, color: COLORS.ink });
  y += 38;

  // 01 - Colors
  builder.text(MARGIN, y, "01 / COLOR TOKENS", { size: 9, bold: true, color: COLORS.muted });
  y += 18;
  const palette: Array<[string, string]> = [
    ["Signal Yellow", "#F5C518"],
    ["Lumina Blue", "#2563EB"],
    ["Deep Navy", "#1E3A5F"],
    ["Ink", "#111827"],
    ["Mint", "#5EEAD4"],
    ["Violet", "#6D28D9"],
    ["Coral", "#E85D5D"],
    ["Mist", "#E5E7EB"],
  ];
  const swatchW = (CONTENT_W - 3 * 12) / 4;
  palette.forEach(([name, value], index) => {
    const col = index % 4;
    const row = Math.floor(index / 4);
    const x = MARGIN + col * (swatchW + 12);
    const swatchY = y + row * 72;
    builder.rect(x, swatchY, swatchW, 40, hex(value), { stroke: COLORS.border });
    builder.text(x, swatchY + 46, name, { size: 8.5, bold: true, color: COLORS.ink });
    builder.text(x, swatchY + 58, value, { size: 8, color: COLORS.muted });
  });
  y += 160;

  // 02 - Typography
  builder.text(MARGIN, y, "02 / TYPOGRAPHY SCALE", { size: 9, bold: true, color: COLORS.muted });
  y += 20;
  const typeSpecimens: Array<[string, number, boolean, string]> = [
    ["Display / 32 Bold", 24, true, "Design with clarity"],
    ["Heading / 20 Bold", 16, true, "Section heading"],
    ["Body / 12 Regular", 11, false, "Body copy built for readable, comfortable line lengths."],
    ["Caption / 9 Medium", 8.5, false, "Supporting captions and metadata labels"],
  ];
  for (const [label, size, bold, sample] of typeSpecimens) {
    builder.text(MARGIN, y, label, { size: 8, color: COLORS.muted });
    builder.text(MARGIN + 150, y - 2, sample, { size, bold, color: COLORS.ink });
    builder.line(MARGIN, y + size + 6, PAGE_W - MARGIN, y + size + 6, hex("#F1F5F9"), 0.6);
    y += size + 22;
  }
  y += 8;

  // 03 - Components
  builder.text(MARGIN, y, "03 / COMPONENT LIBRARY", {
    size: 9,
    bold: true,
    color: COLORS.muted,
  });
  y += 20;
  builder.rect(MARGIN, y, 118, 34, COLORS.indigo);
  builder.text(MARGIN + 25, y + 11, "Primary Button", { size: 9.5, bold: true, color: COLORS.white });
  builder.rect(MARGIN + 134, y, 118, 34, COLORS.white, { stroke: COLORS.border });
  builder.text(MARGIN + 158, y + 11, "Secondary", { size: 9.5, bold: true, color: COLORS.ink });
  builder.rect(MARGIN + 268, y, 236, 34, COLORS.white, { stroke: COLORS.border });
  builder.text(MARGIN + 282, y + 11, "Input field placeholder...", {
    size: 9.5,
    color: COLORS.muted,
  });
  y += 50;

  builder.rect(MARGIN, y, 78, 24, COLORS.indigoSoft, { stroke: COLORS.border });
  builder.text(MARGIN + 16, y + 7, "Badge", { size: 8.5, bold: true, color: COLORS.indigo });
  builder.rect(MARGIN + 92, y, 78, 24, hex("#ECFDF5"), { stroke: hex("#A7F3D0") });
  builder.text(MARGIN + 106, y + 7, "Success", { size: 8.5, bold: true, color: COLORS.emerald });
  builder.rect(MARGIN + 184, y + 4, 34, 16, COLORS.indigo);
  builder.rect(MARGIN + 200, y + 4, 16, 16, COLORS.white);
  builder.text(MARGIN + 230, y + 6, "Toggle - On", { size: 9, color: COLORS.slate });
  builder.rect(MARGIN + 330, y, 174, 24, COLORS.surface, { stroke: COLORS.border });
  builder.rect(MARGIN + 338, y + 6, 50, 12, hex("#F5C518"));
  builder.rect(MARGIN + 394, y + 6, 50, 12, hex("#2563EB"));
  builder.rect(MARGIN + 450, y + 6, 46, 12, hex("#5EEAD4"));
  y += 52;

  // 04 - Guidelines
  builder.text(MARGIN, y, "04 / APPLICATION GUIDELINES", {
    size: 9,
    bold: true,
    color: COLORS.muted,
  });
  y += 20;
  const guidelines = [
    "Use an 8pt spacing grid with 12px card padding and 24px section spacing.",
    "Keep corner radii consistent: 8px controls, 12px cards, 999px pills and badges.",
    "Maintain WCAG AA contrast and never rely on color alone to communicate state.",
    "Use motion sparingly for feedback only, with 150-250ms ease-out transitions.",
  ];
  for (const guideline of guidelines) {
    builder.rect(MARGIN + 1, y + 4, 5, 5, COLORS.indigo);
    y = builder.paragraph(MARGIN + 16, y, guideline, {
      size: 9.5,
      color: COLORS.slate,
      maxWidth: CONTENT_W - 16,
      lineHeight: 14,
    });
    y += 7;
  }
}

/**
 * Builds a branded, multi-page PDF preview for seeded demo products so the
 * downloaded asset matches the marketplace preview instead of a plain text note.
 */
export function buildDemoPdfBuffer(
  demo: DemoPdfInput,
  options: DemoPdfOptions = {}
): Buffer {
  const builder = new PdfBuilder(options);
  buildCoverPage(builder, demo, options);
  buildOverviewPage(builder, demo);

  const isLumina =
    demo.slug === "lumina-ui-design-system" || /lumina/i.test(demo.title);
  if (isLumina) {
    buildLuminaDesignSystemPage(builder);
  } else {
    buildGettingStartedPage(builder, demo);
  }

  return builder.toBuffer(`PixelMart - ${demo.title}`);
}
