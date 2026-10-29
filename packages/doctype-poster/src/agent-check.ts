import { clonePoster, type LocalAssetBytes, type PosterDraftScene, type TextElementV4 } from './model.js';
import { assertPosterScene } from './validation.js';
import { visiblePageElements } from './visible-elements.js';
import type { createTextEngine, LayoutDiagnostic } from './text-layout/index.js';
import { canonical, digestBytes } from './text-layout/identity.js';

export const POSTER_AGENT_CHECK_POLICY = 'poster-agent-check/1';
export const POSTER_AGENT_CHECK_SCOPE = 'all-pages-visible-elements';
/** Aggregate limits complement the shared engine's per-element work limits. */
export const POSTER_AGENT_CHECK_LIMITS = Object.freeze({ textElements: 512, textUnits: 100000, glyphs: 100000, outlineCommands: 1000000, findings: 4096 });
export interface AgentTextFinding extends LayoutDiagnostic { pageId: string; elementId: string }
export interface AgentTextCheck {
  engineVersion: string;
  fontDigests: { fontId: string; sha256: string; axes: Readonly<Record<string, number>> }[];
  layoutInputs: { pageId: string; elementId: string; inputDigest: string }[];
  findings: AgentTextFinding[];
}
type Engine = Awaited<ReturnType<typeof createTextEngine>>;

/** Real deterministic layout; this does not render pixels or certify export output. */
export async function checkAgentDocumentText(scene: PosterDraftScene, bytes: LocalAssetBytes, engine: Engine, builtinReader: (fontId: string) => Promise<Uint8Array>): Promise<AgentTextCheck> {
  assertPosterScene(scene);
  if (scene.schemaVersion !== 4) throw new Error('确定性文字检查只支持 v4 海报');
  const owned = clonePoster(scene), resources = Object.fromEntries(Object.keys(scene.fontSources).map(id => [id, bytes[id]?.slice()]));
  const elements = visiblePageElements(owned).filter((item): item is typeof item & { element: TextElementV4 } => item.element.type === 'text' && 'defaultStyle' in item.element);
  if (elements.length > POSTER_AGENT_CHECK_LIMITS.textElements || elements.reduce((sum, item) => sum + item.element.text.length, 0) > POSTER_AGENT_CHECK_LIMITS.textUnits) throw new RangeError('整篇文字检查超过元素或字符工作预算，未完成检查');
  const requested = new Set<string>();
  for (const { element } of elements) { requested.add(element.defaultStyle.fontId); for (const run of element.runs) requested.add(run.style.fontId); }
  // Resolving an empty set still validates every declared user font source.
  const fonts = await engine.resolveFontInstances(owned, resources, builtinReader, [...requested].sort());
  try {
    const result: AgentTextCheck = { engineVersion: engine.engineVersion, fontDigests: fonts.fontIds.map(fontId => {
      const access = engine.access(fonts, fontId);
      return { fontId, sha256: access.sourceDigest, axes: { ...access.axes } };
    }), layoutInputs: [], findings: [] };
    let glyphs = 0, commands = 0;
    for (const { id, pageId, element } of elements) {
      const layout = engine.layoutText({ element, fonts });
      glyphs += layout.glyphs.length; commands += layout.paths.reduce((sum, path) => sum + path.commands.length, 0);
      if (glyphs > POSTER_AGENT_CHECK_LIMITS.glyphs || commands > POSTER_AGENT_CHECK_LIMITS.outlineCommands || result.findings.length + layout.diagnostics.length > POSTER_AGENT_CHECK_LIMITS.findings) throw new RangeError('整篇文字检查超过布局或诊断工作预算，未完成检查');
      result.layoutInputs.push({ pageId, elementId: id, inputDigest: layout.inputDigest });
      result.findings.push(...layout.diagnostics.map(finding => ({ ...finding, pageId, elementId: id })));
    }
    return result;
  } finally { fonts.release(); }
}

/** Captured-report identity. A caller must also retain its own round/session identity. */
export function agentCheckBasisDigest(basis: { workingCopyDigest: string; capability: string; complete: boolean; engineVersion: string | null; fontDigests: AgentTextCheck['fontDigests'] }): string {
  const { workingCopyDigest, capability, complete, engineVersion, fontDigests } = basis;
  return digestBytes(new TextEncoder().encode(canonical({ workingCopyDigest, capability, complete, engineVersion, fontDigests, checkPolicy: POSTER_AGENT_CHECK_POLICY, scope: POSTER_AGENT_CHECK_SCOPE, limits: POSTER_AGENT_CHECK_LIMITS })));
}
