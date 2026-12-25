export interface ExtractedPdfText {
  text: string;
  pageCount: number;
  extractedCharCount: number;
  isScanned: boolean;
}

/**
 * Extracts plain text from a PDF buffer strictly on the server using local pdfjs-dist.
 * Used both for redacting digital result slips before AI reading and for indexing study notes.
 * Leaves server/modules/results/pdfExtractor.ts completely untouched.
 */
export async function extractPlainTextFromPdfBuffer(buffer: Buffer): Promise<ExtractedPdfText> {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(buffer);
  const loadingTask = pdfjsLib.getDocument({
    data,
    useSystemFonts: true,
    verbosity: 0,
  });

  try {
    const doc = await loadingTask.promise;
    const pageCount = doc.numPages;
    const pageTexts: string[] = [];

    for (let pageNum = 1; pageNum <= pageCount; pageNum += 1) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();
      const lines = new Map<number, Array<{ x: number; str: string }>>();

      for (const item of content.items) {
        if (!('str' in item) || typeof item.str !== 'string') continue;
        const text = item.str.trim();
        if (!text) continue;
        const tx = item.transform;
        const x = typeof tx?.[4] === 'number' ? tx[4] : 0;
        const y = typeof tx?.[5] === 'number' ? Math.round(tx[5] / 3) * 3 : 0;
        const bucket = lines.get(y) ?? [];
        bucket.push({ x, str: text });
        lines.set(y, bucket);
      }

      const sortedY = Array.from(lines.keys()).sort((a, b) => b - a);
      const rows = sortedY.map((y) => {
        const items = lines.get(y)!.sort((a, b) => a.x - b.x);
        return items.map((i) => i.str).join(' ');
      });

      if (rows.length > 0) {
        pageTexts.push(`--- Page ${pageNum} ---\n${rows.join('\n')}`);
      }
    }

    await loadingTask.destroy();

    const text = pageTexts.join('\n\n');
    const extractedCharCount = text.replace(/\s+/g, '').length;
    return {
      text,
      pageCount,
      extractedCharCount,
      isScanned: extractedCharCount < 25,
    };
  } catch (err) {
    await loadingTask.destroy().catch(() => undefined);
    throw err;
  }
}
