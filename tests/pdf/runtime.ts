import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export interface PdfInspectionImage {
  object: string;
  width: number;
  height: number;
  bitsPerComponent: number;
  colorSpace: string;
  decode: number[];
  filters: string[];
  interpolate: boolean;
  encodedStreamSha256: string;
  decodedPixelBytes: number;
  decodedPixelsSha256: string;
  fullyDecoded: boolean;
  softMask: string | null;
}
export interface PdfInspectionPage {
  page: number;
  object: string;
  boxesPt: Record<'MediaBox' | 'CropBox' | 'TrimBox' | 'BleedBox', [number, number, number, number]>;
  userUnit: number;
  rotate: number;
  operatorCounts: Record<string, number>;
  counts: Record<string, number>;
  imagePlacements: Array<{ image: string; ctm: number[]; pixelToPdfPt: number[]; minimumDpi: number; softMask: string | null; fillAlpha: number; blend: string }>;
  formPlacements: Array<Record<string, unknown>>;
  shadingPlacements: Array<Record<string, unknown>>;
}
export interface PdfInspection {
  status: 'passed';
  profile: 'poster-pdf-1.4';
  strictParse: true;
  allXrefObjectsResolved: true;
  allStreamsDecoded: true;
  input: { name: string; byteLength: number; sha256: string };
  tools: { python: string; pypdf: string; Pillow: string };
  counts: Record<string, number>;
  pages: PdfInspectionPage[];
  images: PdfInspectionImage[];
}
export interface RenderedPdfPage { page: number; path: string; bytes: Uint8Array }
export interface RenderPdfOptions { dpi?: number; page?: number; outputDirectory?: string }

const execute = promisify(execFile);
const inspectorPath = fileURLToPath(new URL('./inspect_pdf.py', import.meta.url));

async function runTool(executable: string, args: string[], setting: string): Promise<void> {
  let stderr: string;
  try {
    ({ stderr } = await execute(executable, args, { windowsHide: true, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }));
  } catch (error) {
    const failure = error as Error & { code?: string | number; stderr?: string; stdout?: string };
    const detail = failure.stderr?.trim() || failure.stdout?.trim() || failure.message;
    throw new Error(`${setting} (${executable}) failed: ${detail}. Install the required runtime or set ${setting} to its executable.`, { cause: error });
  }
  // Poppler syntax warnings and Python warnings must not silently become passes.
  if (stderr.trim()) throw new Error(`${setting} reported diagnostics: ${stderr.trim()}`);
}

/** Read the real export with the pinned strict parser; never repair or rewrite it. */
export async function inspectPdf(path: string): Promise<PdfInspection> {
  const pdfPath = resolve(path), reportPath = join(dirname(pdfPath), `${basename(pdfPath, extname(pdfPath))}.inspection.json`);
  const bytes = await readFile(pdfPath);
  await runTool(process.env.POSTER_PYTHON || 'python', ['-B', inspectorPath, pdfPath, reportPath], 'POSTER_PYTHON');
  const report = JSON.parse(await readFile(reportPath, 'utf8')) as PdfInspection;
  if (report.status !== 'passed' || report.profile !== 'poster-pdf-1.4' || report.strictParse !== true
    || report.allXrefObjectsResolved !== true || report.allStreamsDecoded !== true || !Array.isArray(report.pages) || !Array.isArray(report.images))
    throw new Error(`Strict PDF inspection did not pass: ${reportPath}`);
  if (report.tools.pypdf !== '6.10.0' || report.tools.Pillow !== '12.3.0')
    throw new Error('PDF inspection requires the pinned dependencies in tests/pdf/requirements.txt');
  if (report.input.name !== basename(pdfPath) || report.input.byteLength !== bytes.length
    || report.input.sha256 !== createHash('sha256').update(bytes).digest('hex'))
    throw new Error(`PDF inspection report does not identify the supplied export: ${reportPath}`);
  return report;
}

/** Render complete PDF pages with an independent renderer, preserving page order.
 * Each call gets a fresh directory, so an old PNG cannot satisfy a new run.
 */
export async function renderPdf(path: string, options: RenderPdfOptions = {}): Promise<RenderedPdfPage[]> {
  const pdfPath = resolve(path), dpi = options.dpi ?? 96;
  if (!Number.isFinite(dpi) || dpi < 1 || dpi > 1200) throw new RangeError('PDF render DPI must be between 1 and 1200');
  if (options.page !== undefined && (!Number.isSafeInteger(options.page) || options.page < 1)) throw new RangeError('PDF render page must be a positive integer');
  const outputRoot = resolve(options.outputDirectory ?? dirname(pdfPath));
  await mkdir(outputRoot, { recursive: true });
  const directory = await mkdtemp(join(outputRoot, `${basename(pdfPath, extname(pdfPath))}.render-`));
  const args = ['-png', '-r', String(dpi)];
  if (options.page !== undefined) args.push('-f', String(options.page), '-l', String(options.page));
  args.push(pdfPath, join(directory, 'page'));
  await runTool(process.env.POSTER_PDFTOPPM || 'pdftoppm', args, 'POSTER_PDFTOPPM');
  const files = (await readdir(directory)).map(name => ({ name, match: /^page-(\d+)\.png$/.exec(name) }))
    .filter((entry): entry is { name: string; match: RegExpExecArray } => entry.match !== null)
    .map(({ name, match }) => ({ page: Number(match[1]), path: join(directory, name) })).sort((left, right) => left.page - right.page);
  if (!files.length || files.some((file, index) => file.page !== (options.page ?? 1) + index)
    || (options.page !== undefined && files.length !== 1)) throw new Error('Poppler did not produce the requested PDF page sequence');
  return Promise.all(files.map(async file => {
    const bytes = await readFile(file.path);
    if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error(`Poppler did not produce a PNG: ${file.path}`);
    return { ...file, bytes };
  }));
}
