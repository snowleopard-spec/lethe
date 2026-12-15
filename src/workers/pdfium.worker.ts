import { PDFiumLibrary } from '@hyzyla/pdfium';
import wasmUrl from '@hyzyla/pdfium/pdfium.wasm?url';
import { expose } from './rpc';
import { PdfiumEngine } from '../engines/pdfium';

expose(async () => new PdfiumEngine(await PDFiumLibrary.init({ wasmUrl })));
