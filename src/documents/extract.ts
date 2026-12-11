export interface ExtractedDocument {
  kind: string;
  text: string;
  pages?: number;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46];

export function sniffDocument(bytes: Uint8Array): string | undefined {
  if (bytes.length >= PDF_MAGIC.length && PDF_MAGIC.every((byte, index) => bytes[index] === byte)) return "pdf";
  return undefined;
}

export async function extractDocument(bytes: Uint8Array): Promise<ExtractedDocument | undefined> {
  const kind = sniffDocument(bytes);
  if (kind === "pdf") return extractPdf(bytes);
  return undefined;
}

async function extractPdf(bytes: Uint8Array): Promise<ExtractedDocument> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(bytes.slice());
  const { totalPages, text } = await extractText(pdf, { mergePages: true });
  const merged = Array.isArray(text) ? text.join("\n\n") : text;
  return { kind: "pdf", text: merged, pages: totalPages };
}
