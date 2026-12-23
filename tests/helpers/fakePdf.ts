export interface FakePdfTextRun {
  text: string;
  x: number;
  y: number;
  size?: number;
}

function escapePdfString(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Generates a real, structurally valid PDF 1.4 buffer with positioned text runs
 * and accurate xref byte offsets so pdfjs-dist parses it natively.
 */
export function buildFakePdf(pages: FakePdfTextRun[][]): Buffer {
  const safePages = pages.length > 0 ? pages : [[]];
  const objects: string[] = [];

  // Object 1: Catalog, Object 2: Pages, Object 3: Font (Helvetica)
  const fontObjNum = 3;
  const pageObjNums: number[] = [];
  let nextObjNum = 4;

  const pageEntries: Array<{ pageObjNum: number; contentObjNum: number; stream: string }> = [];
  for (const runs of safePages) {
    const pageObjNum = nextObjNum++;
    const contentObjNum = nextObjNum++;
    pageObjNums.push(pageObjNum);

    const streamLines: string[] = [];
    for (const run of runs) {
      const size = run.size ?? 10;
      const x = Number(run.x.toFixed(2));
      const y = Number(run.y.toFixed(2));
      streamLines.push(`BT /F1 ${size} Tf 1 0 0 1 ${x} ${y} Tm (${escapePdfString(run.text)}) Tj ET`);
    }
    pageEntries.push({
      pageObjNum,
      contentObjNum,
      stream: streamLines.join('\n'),
    });
  }

  objects[1] = `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`;
  objects[2] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>\nendobj\n`;
  objects[fontObjNum] = `${fontObjNum} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`;

  for (const entry of pageEntries) {
    const byteLen = Buffer.byteLength(entry.stream, 'latin1');
    objects[entry.pageObjNum] =
      `${entry.pageObjNum} 0 obj\n` +
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
      `/Resources << /Font << /F1 ${fontObjNum} 0 R >> >> ` +
      `/Contents ${entry.contentObjNum} 0 R >>\n` +
      `endobj\n`;
    objects[entry.contentObjNum] =
      `${entry.contentObjNum} 0 obj\n` +
      `<< /Length ${byteLen} >>\n` +
      `stream\n${entry.stream}\nendstream\n` +
      `endobj\n`;
  }

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 1; i < nextObjNum; i += 1) {
    offsets[i] = Buffer.byteLength(body, 'latin1');
    body += objects[i];
  }

  const xrefStart = Buffer.byteLength(body, 'latin1');
  let xref = `xref\n0 ${nextObjNum}\n0000000000 65535 f \n`;
  for (let i = 1; i < nextObjNum; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  const trailer =
    `trailer\n<< /Size ${nextObjNum} /Root 1 0 R >>\n` +
    `startxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(body + xref + trailer, 'latin1');
}

/**
 * Generates a scanned/image-only style PDF containing zero text operators.
 */
export function buildScannedEmptyFakePdf(): Buffer {
  return buildFakePdf([[]]);
}
