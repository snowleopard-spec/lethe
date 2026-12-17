// Early warning for PDFs too large for MuPDF's WebAssembly heap (2 GB, fixed in the build).
// Measured in WebKit on image-heavy A4 files (PROGRESS.md §13): 250 MB redacts twice in a
// row, 272 MB runs out of memory. Real files with a different structure may fail sooner.

/** Above this working-copy size redaction is likely to run out of memory. */
export const LIKELY_TOO_LARGE = 250e6;
/** Above this, warn that the file is close to the limit. */
export const NEAR_LIMIT = 200e6;

/** The notice to show for a working copy of this many bytes, or null for none. */
export function sizeNotice(bytes: number): string | null {
  const mb = Math.round(bytes / 1e6);
  if (bytes > LIKELY_TOO_LARGE) {
    return `This PDF is ${mb} MB, likely too large to redact (the limit is about 250 MB). Split it into smaller files first and redact them one at a time.`;
  }
  if (bytes > NEAR_LIMIT) {
    return `This PDF is ${mb} MB, close to the size limit of about 250 MB. If redaction stops for lack of memory, split it into smaller files.`;
  }
  return null;
}
