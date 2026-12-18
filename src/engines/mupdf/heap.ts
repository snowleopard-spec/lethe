// MuPDF's wasm module writes its heap view (HEAPU8) onto the object it is given as
// globalThis.$libmupdf_wasm_Module. Providing that object, before 'mupdf' is first imported,
// lets the engine report its heap size for the log (owner's log 2026-12-19: memory pressure on
// large files). Imported first by ./util; if 'mupdf' was loaded earlier, the size is unknown.
const g = globalThis as { $libmupdf_wasm_Module?: { HEAPU8?: Uint8Array } };
export const wasmModule = (g.$libmupdf_wasm_Module ??= {});
