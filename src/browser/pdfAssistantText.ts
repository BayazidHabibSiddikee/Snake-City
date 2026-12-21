/** Build a bounded, page-labelled excerpt for explicit sharing with an assistant. */
export async function buildPdfAssistantExcerpt(
  firstPage: number,
  lastPage: number,
  readPage: (page: number) => Promise<string>,
  limit = 115_000,
): Promise<string> {
  let result = '';
  let hasText = false;
  for (let page = firstPage; page <= lastPage; page++) {
    const text = (await readPage(page)).trim();
    if (text) hasText = true;
    const part = text ? `\n\n[Page ${page}]\n${text}` : `\n\n[Page ${page}: no readable text extracted.]`;
    if (result.length + part.length > limit) {
      result += part.slice(0, Math.max(0, limit - result.length));
      result += '\n\n[Document text truncated; later content was not shared.]';
      break;
    }
    result += part;
  }
  return hasText ? result.trim() : '';
}
