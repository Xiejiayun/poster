import type { LocalAssetBytes } from './model-v3.js';
import type { FontInstance, PosterDraftSceneV4 } from './model-v4.js';
import { collectResourceEntries, remapResourceReferences, type ResourceIdMaps } from './resources.js';
import { digestBytes } from './text-layout/identity.js';
import { Decisions, equal, hash, ownJson, SIDES, sortedUnion, triple } from './merge-v4-common.js';
import type { MergeResourceBinding, MergeRetentionRequirement, MergeSide, ResourceCandidate, SideResourceRemap, V4MergeInput } from './merge-v4-types.js';

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, i) => byte === b[i]);
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const arrayBufferOf = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer')!.get!;
const arrayLengthOf = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteLength')!.get!;
function uniqueId(used: Set<string>, prefix: string, identity: unknown): string {
  const stem = `m6-${prefix}-${hash(identity).slice(0, 24)}`;
  let result = stem, ordinal = 1;
  while (used.has(result)) result = `${stem}-${ordinal++}`;
  used.add(result); return result;
}
/** Synchronous capture. Byte arrays do not survive into the public plan. */
export function captureResources(sources: Record<MergeSide, PosterDraftSceneV4>, input: V4MergeInput): ResourceCandidate[] {
  const facts: ResourceCandidate[] = [], variants = new Map<string, { fact: ResourceCandidate; bytes: Uint8Array }[]>();
  const used = new Set(SIDES.flatMap(side => [...Object.keys(sources[side].assets), ...Object.keys(sources[side].fontSources)]));
  // Remote owns its original IDs, even when a local variant was encountered first in JSON.
  for (const side of ['remote', 'base', 'local'] as const) {
    const bytes: LocalAssetBytes = input[side].bytes;
    if (!bytes || ![Object.prototype, null].includes(Object.getPrototypeOf(bytes))) throw new TypeError('合并资源字节表无效');
    for (const entry of collectResourceEntries(sources[side])) {
      const property = Object.getOwnPropertyDescriptor(bytes, entry.id);
      const raw = property && 'value' in property ? property.value : undefined;
      if (!(raw instanceof Uint8Array) || !(arrayBufferOf.call(raw) instanceof ArrayBuffer) || arrayLengthOf.call(raw) !== entry.metadata.byteLength) throw new TypeError(`合并资源字节缺失、共享或长度不符：${side}/${entry.id}`);
      // Use TypedArray intrinsics: caller-defined slice/species/getters must not
      // execute while capturing the immutable identity.
      const owned = new Uint8Array(entry.metadata.byteLength); Uint8Array.prototype.set.call(owned, raw);
      const digest = digestBytes(owned);
      if (entry.kind === 'font' && entry.metadata.digest !== digest) throw new TypeError(`字体源摘要与实际字节不符：${side}/${entry.id}`);
      const prior = variants.get(entry.id) ?? [];
      const same = prior.find(row => row.fact.source.kind === entry.kind && equal(row.fact.metadata, entry.metadata) && sameBytes(row.bytes, owned));
      const outputId = same?.fact.outputId ?? (prior.length ? uniqueId(used, entry.kind, [entry.id, entry.kind, entry.metadata, digest]) : entry.id);
      const fact: ResourceCandidate = { source: { side, kind: entry.kind, id: entry.id }, metadata: entry.metadata, digest, byteLength: owned.length, outputId };
      facts.push(fact);
      if (!same) { prior.push({ fact, bytes: owned }); variants.set(entry.id, prior); }
    }
  }
  return facts.sort((a, b) => SIDES.indexOf(a.source.side) - SIDES.indexOf(b.source.side) || (a.source.id < b.source.id ? -1 : a.source.id > b.source.id ? 1 : 0));
}
export function retentionFor(facts: readonly ResourceCandidate[]): MergeRetentionRequirement {
  const unique = [...new Map(facts.map(fact => [fact.outputId, fact])).values()];
  const images = unique.filter(fact => fact.source.kind === 'image'), fonts = unique.filter(fact => fact.source.kind === 'font');
  return { totalBytes: unique.reduce((sum, fact) => sum + fact.byteLength, 0), imageBytes: images.reduce((sum, fact) => sum + fact.byteLength, 0),
    fontBytes: fonts.reduce((sum, fact) => sum + fact.byteLength, 0), imageCount: images.length, fontSourceCount: fonts.length, resourceCandidates: facts };
}
export interface MergedResources {
  sources: Record<MergeSide, PosterDraftSceneV4>;
  assets: PosterDraftSceneV4['assets']; fontSources: PosterDraftSceneV4['fontSources']; fonts: PosterDraftSceneV4['fonts'];
  bindings: MergeResourceBinding[]; remaps: SideResourceRemap[];
  excludedResources: Set<string>; excludedFonts: Set<string>;
}
export function mergeResources(sources: Record<MergeSide, PosterDraftSceneV4>, facts: readonly ResourceCandidate[], decisions: Decisions): MergedResources {
  const maps = triple((): ResourceIdMaps => ({ imageIds: {}, fontSourceIds: {}, fontIds: {} }));
  const selected: ResourceCandidate[] = [], excludedResources = new Set<string>(), excludedFonts = new Set<string>();
  for (const id of sortedUnion(facts.map(fact => fact.source.id))) {
    const candidates = triple(side => facts.find(fact => fact.source.side === side && fact.source.id === id));
    const variants = [...new Map(facts.filter(fact => fact.source.id === id).map(fact => [fact.outputId, fact])).values()];
    let active: ResourceCandidate[];
    if (variants.length > 1) {
      const choice = decisions.conflict('resource-identity', `resources.${id}`, [], candidates, [...SIDES, 'keep-both']);
      active = !choice || choice === 'keep-both' ? variants : candidates[choice] ? [candidates[choice]!] : [];
      if (choice && choice !== 'keep-both') for (const variant of variants) if (!active.includes(variant) && !active.some(row => row.outputId === variant.outputId)) excludedResources.add(variant.outputId);
    } else {
      const present = decisions.merge(`resources.${id}`, [], triple(side => candidates[side] ? true : undefined));
      active = present ? variants : [];
    }
    selected.push(...active);
    for (const side of SIDES) {
      const fact = candidates[side]; if (!fact) continue;
      const table = fact.source.kind === 'image' ? maps[side].imageIds! : maps[side].fontSourceIds!;
      // Selecting a resource does not rewrite another side's old framing or
      // font metrics onto that content. Dependent entity choices remain explicit.
      (table as Record<string, string>)[id] = fact.outputId;
    }
  }
  const normalizedFonts = triple(side => Object.fromEntries(Object.entries(sources[side].fonts).map(([id, font]) => [id,
    font.kind === 'user' ? { ...font, sourceId: maps[side].fontSourceIds![font.sourceId] ?? font.sourceId } : font])) as Record<string, FontInstance>);
  const fonts: Record<string, FontInstance> = {}, used = new Set(SIDES.flatMap(side => Object.keys(sources[side].fonts)));
  for (const id of sortedUnion(...SIDES.map(side => Object.keys(normalizedFonts[side])))) {
    const candidates = triple(side => normalizedFonts[side][id]);
    const variants: { font: FontInstance; outputId: string }[] = [];
    for (const side of ['remote', 'base', 'local'] as const) {
      const font = candidates[side]; if (!font) continue;
      let same = variants.find(row => equal(row.font, font));
      if (!same) { same = { font, outputId: variants.length ? uniqueId(used, 'instance', [id, font]) : id }; variants.push(same); }
      (maps[side].fontIds as Record<string, string>)[id] = same.outputId;
    }
    if (variants.length > 1) {
      const choice = decisions.conflict('font-instance', `fonts.${id}`, [], candidates, [...SIDES, 'keep-both']);
      if (!choice || choice === 'keep-both') for (const variant of variants) fonts[variant.outputId] = variant.font;
      else if (candidates[choice]) {
        const outputId = maps[choice].fontIds![id]!; fonts[outputId] = candidates[choice]!;
      }
      if (choice && choice !== 'keep-both') for (const variant of variants) if (!Object.hasOwn(fonts, variant.outputId)) excludedFonts.add(variant.outputId);
    } else {
      const font = decisions.merge(`fonts.${id}`, [], candidates);
      if (font) fonts[id] = font;
    }
  }
  const assets: PosterDraftSceneV4['assets'] = {}, fontSources: PosterDraftSceneV4['fontSources'] = {};
  const bindings: MergeResourceBinding[] = [];
  for (const fact of selected.sort((a, b) => a.outputId < b.outputId ? -1 : a.outputId > b.outputId ? 1 : 0)) {
    if (fact.source.kind === 'image') assets[fact.outputId] = fact.metadata as PosterDraftSceneV4['assets'][string];
    else fontSources[fact.outputId] = fact.metadata as PosterDraftSceneV4['fontSources'][string];
    bindings.push({ outputId: fact.outputId, source: fact.source, digest: fact.digest, byteLength: fact.byteLength });
  }
  return { sources: triple(side => Object.values(maps[side]).every(table => Object.entries(table).every(([from, to]) => from === to))
    ? ownJson(sources[side]) : remapResourceReferences(sources[side], maps[side])), assets, fontSources, fonts, bindings,
    remaps: SIDES.map(side => ({ side, maps: maps[side] })), excludedResources, excludedFonts };
}

/** A retained entity keeps its dependencies after an implicit declaration deletion.
 * Explicitly rejected variants are never resurrected to satisfy another choice. */
export function restoreReferencedResources(scene: PosterDraftSceneV4, resources: MergedResources, facts: readonly ResourceCandidate[]): void {
  const fontIds = new Set<string>(), imageIds = new Set<string>();
  for (const element of Object.values(scene.elements)) {
    if (element.type === 'image' && element.assetId) imageIds.add(element.assetId);
    if (element.type === 'text') { fontIds.add(element.defaultStyle.fontId); for (const run of element.runs) fontIds.add(run.style.fontId); }
  }
  for (const id of fontIds) if (!scene.fonts[id] && !resources.excludedFonts.has(id)) {
    const font = SIDES.map(side => resources.sources[side].fonts[id]).find(Boolean);
    if (font) scene.fonts[id] = font;
  }
  const sourceIds = new Set(Object.values(scene.fonts).flatMap(font => font.kind === 'user' ? [font.sourceId] : []));
  for (const [kind, ids] of [['image', imageIds], ['font', sourceIds]] as const) for (const id of ids) {
    if (resources.excludedResources.has(id) || resources.bindings.some(binding => binding.outputId === id)) continue;
    const fact = facts.find(row => row.outputId === id && row.source.kind === kind);
    if (!fact) continue;
    if (kind === 'image') scene.assets[id] = fact.metadata as PosterDraftSceneV4['assets'][string];
    else scene.fontSources[id] = fact.metadata as PosterDraftSceneV4['fontSources'][string];
    resources.bindings.push({ outputId: id, source: fact.source, digest: fact.digest, byteLength: fact.byteLength });
  }
  resources.bindings.sort((a, b) => a.outputId < b.outputId ? -1 : a.outputId > b.outputId ? 1 : 0);
}
