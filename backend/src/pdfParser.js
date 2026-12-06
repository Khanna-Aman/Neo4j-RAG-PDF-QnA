import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');

export function isPdfBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 5) return false;
  return buffer.subarray(0, 5).equals(PDF_MAGIC);
}

export async function extractTextFromPdfBuffer(buffer) {
  if (!isPdfBuffer(buffer)) {
    const err = new Error('Invalid PDF payload: missing %PDF- header');
    err.statusCode = 400;
    throw err;
  }

  const uint8 = new Uint8Array(buffer);
  const loadingTask = pdfjsLib.getDocument({
    data: uint8,
    useSystemFonts: true,
    isEvalSupported: false,
  });

  const pdfDoc = await loadingTask.promise;
  const pageTexts = [];

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const content = await page.getTextContent();
    const pageStr = content.items
      .map((item) => (typeof item.str === 'string' ? item.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (pageStr) pageTexts.push(pageStr);
  }

  const text = pageTexts.join('\n\n').trim();
  if (!text) {
    const err = new Error('PDF contains no extractable text layer');
    err.statusCode = 400;
    throw err;
  }

  return {
    text,
    pageCount: pdfDoc.numPages,
  };
}
