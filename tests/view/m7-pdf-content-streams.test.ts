import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import type { OutlineCommand } from '@unidocs/doctype-poster';
import { createPdfWorkBudget } from '../../packages/view-poster/src/pdf-budget.js';
import { createPdfWriter, DEFAULT_PDF_WRITER_LIMITS } from '../../packages/view-poster/src/pdf-writer.js';
import { inspectPdf, renderPdf } from '../pdf/runtime.js';

it('preserves fractional coordinates across bounded content streams in independent PDF parsers and renderers', async () => {
  const root = resolve('.local/pdf-content-stream-tests'); await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'run-'));
  const box = { x: 0, y: 0, width: 240, height: 160 };
  const commands: OutlineCommand[] = [];
  for (let index = 0; index < 1500; index++) {
    const x = index % 50 * 4 + .4952, y = Math.floor(index / 50) * 4 + .9887;
    commands.push({ type: 'M', values: [x, y] }, { type: 'L', values: [x + 2.45, y] },
      { type: 'C', values: [x + 2.45, y + 1.25, x + 1.25, y + 2.45, x, y + 2.45] }, { type: 'Z', values: [] });
  }
  let reference: Uint8Array | undefined;
  for (const limit of [64, 127, 65_536]) {
    const budget = createPdfWorkBudget();
    const writer = createPdfWriter({ ...DEFAULT_PDF_WRITER_LIMITS, maxOpenStreamBytes: limit }, budget, async () => {});
    try {
      const page = writer.beginPage({ mediaBoxPt: box, cropBoxPt: box, trimBoxPt: box, bleedBoxPt: box });
      await page.path(commands, { fill: { kind: 'solid', rgb: [.2, .4, .8], alpha: 1 }, fillRule: 'nonzero', order: 'fill-stroke' });
      page.end(); const file = writer.finish(), path = join(directory, `streams-${limit}.pdf`);
      try { await writeFile(path, file.bytes); } finally { file.release(); }
      const inspection = await inspectPdf(path);
      expect(inspection.counts.pathCommands).toBe(commands.length);
      expect(inspection.pages[0].operatorCounts).toMatchObject({ m: 1500, l: 1500, c: 1500, h: 1500, f: 1 });
      expect(inspection.counts.streams).toBeGreaterThan(1);
      const rendered = await renderPdf(path, { dpi: 96 }); expect(rendered).toHaveLength(1);
      if (reference) expect(Buffer.from(rendered[0].bytes).equals(Buffer.from(reference))).toBe(true);
      else reference = rendered[0].bytes;
    } finally { writer.dispose(); }
    expect(budget.usedBytes).toBe(0);
  }
}, 60_000);
