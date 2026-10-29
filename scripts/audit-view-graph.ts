import type { Metafile } from 'esbuild';

const normal = (path: string) => path.replaceAll('\\', '/').replace(/^\.\//, '');
const entries = ['interactive', 'thumbnail'] as const;
const pdfSources = ['pdf-download-plan', 'pdf-render', 'pdf-raster-region', 'pdf-photo', 'pdf-writer']
  .map(name => `packages/view-poster/src/${name}.ts`);

/** Inspect the emitted graph, including shared chunks, rather than assuming a
 * source-level dynamic import keeps the implementation out of startup code. */
export function auditViewGraph(metafile: Metafile) {
  const outputs = new Map(Object.entries(metafile.outputs).map(([path, value]) => [normal(path), value]));
  const roots = Object.fromEntries(entries.map(name => {
    const matches = [...outputs].filter(([, output]) => normal(output.entryPoint ?? '') === `packages/view-poster/src/${name}.ts`);
    if (matches.length !== 1) throw new Error(`Missing or ambiguous View entrypoint: ${name}`);
    return [name, matches[0]![0]];
  })) as Record<typeof entries[number], string>;
  const walk = (root: string, dynamic: boolean) => {
    const found = new Set<string>();
    const visit = (path: string) => {
      if (found.has(path)) return;
      const output = outputs.get(path);
      if (!output) throw new Error(`View import does not identify an emitted file: ${path}`);
      found.add(path);
      for (const edge of output.imports) {
        if (edge.external || (!dynamic && edge.kind === 'dynamic-import')) continue;
        visit(normal(edge.path));
      }
    };
    visit(root); return [...found].sort();
  };
  const inputNames = (paths: readonly string[]) => new Set(paths.flatMap(path => Object.entries(outputs.get(path)!.inputs)
    .filter(([, input]) => input.bytesInOutput > 0).map(([input]) => normal(input))));
  const initial = Object.fromEntries(entries.map(name => [name, walk(roots[name], false)])) as Record<typeof entries[number], string[]>;
  const reachable = walk(roots.interactive, true);
  const startupInputs = inputNames(entries.flatMap(name => initial[name]));
  const reachableInputs = inputNames(reachable);
  for (const source of pdfSources) {
    if (startupInputs.has(source)) throw new Error(`PDF implementation leaked into initial View graph: ${source}`);
    if (!reachableInputs.has(source)) throw new Error(`PDF implementation is not reachable from interactive View: ${source}`);
  }
  if (Object.keys(metafile.inputs).some(path => /agent-runtime|operator-cloudflare|service-auth/.test(path)))
    throw new Error('Server module leaked into View');
  const initialSet = new Set(entries.flatMap(name => initial[name]));
  return {
    format: 'poster-view-code-graph', version: 1,
    initial: Object.fromEntries(entries.map(name => [name, {
      files: initial[name], bytes: initial[name].reduce((sum, path) => sum + outputs.get(path)!.bytes, 0),
    }])),
    pdf: {
      sources: pdfSources,
      files: reachable.filter(path => !initialSet.has(path) && [...inputNames([path])].some(input => pdfSources.includes(input))),
    },
    outputs: [...outputs].sort(([a], [b]) => a.localeCompare(b)).map(([path, output]) => ({
      path, bytes: output.bytes,
      imports: output.imports.map(edge => ({ path: normal(edge.path), kind: edge.kind, external: edge.external ?? false })),
      inputs: Object.entries(output.inputs).filter(([, input]) => input.bytesInOutput > 0)
        .map(([source, input]) => ({ source: normal(source), bytes: input.bytesInOutput })),
    })),
  };
}
