import { canonical, digestBytes } from './text-layout/identity.js';
import type { MergeChoice, MergeConflict, MergeConflictKind, MergeIssue, MergeSide, MergeValue } from './merge-v4-types.js';

export const SIDES: readonly MergeSide[] = ['base', 'local', 'remote'];
export const hash = (value: unknown): string => digestBytes(new TextEncoder().encode(canonical(value)));
export const equal = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);
export const value = (item: unknown): MergeValue => item === undefined ? { present: false } : { present: true, value: item };
export const sortedUnion = (...arrays: readonly string[][]): string[] => [...new Set(arrays.flat())].sort();
export const triple = <T>(fn: (side: MergeSide) => T): Record<MergeSide, T> => ({ base: fn('base'), local: fn('local'), remote: fn('remote') });
export type Row = Record<string, unknown>;

/** Copy only bounded, inert JSON: validation must not invoke caller accessors. */
export function ownJson<T>(input: T): T {
  let count = 0, textBytes = 0;
  const active = new Set<object>();
  function visit(item: unknown, depth: number): unknown {
    if (++count > 1_000_000 || depth > 64) throw new TypeError('合并输入的值数量或深度超限');
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (typeof item === 'string') {
      textBytes += new TextEncoder().encode(item).length;
      if (textBytes > 32 * 1024 * 1024) throw new TypeError('合并输入文字字节超限');
      return item;
    }
    if (!item || typeof item !== 'object' || active.has(item)
      || (!Array.isArray(item) && ![Object.prototype, null].includes(Object.getPrototypeOf(item)))) throw new TypeError('合并输入必须是无环的普通 JSON');
    active.add(item);
    const descriptors = Object.getOwnPropertyDescriptors(item), keys = Object.keys(item);
    if (Object.getOwnPropertySymbols(item).length || keys.some(key => !('value' in descriptors[key]!))) throw new TypeError('合并输入不接受访问器或 Symbol');
    if (Array.isArray(item) && (keys.length !== item.length || keys.some((key, index) => key !== String(index)))) throw new TypeError('合并数组不接受空位或附加字段');
    const result = Array.isArray(item) ? keys.map(key => visit(descriptors[key]!.value, depth + 1))
      : Object.fromEntries(keys.map(key => [key, visit(descriptors[key]!.value, depth + 1)]));
    active.delete(item); return result;
  }
  return visit(input, 0) as T;
}

export class Decisions {
  readonly conflicts: MergeConflict[] = [];
  readonly unresolved: MergeConflict[] = [];
  readonly issues: MergeIssue[] = [];
  readonly used = new Set<string>();
  readonly choices: Readonly<Record<string, MergeChoice>>;
  constructor(choices: Readonly<Record<string, MergeChoice>>) { this.choices = choices; }
  conflict(kind: MergeConflictKind, target: string, fields: readonly string[], candidates: Record<MergeSide, unknown>,
    allowed: readonly MergeChoice[] = SIDES): MergeChoice | undefined {
    const views = triple(side => value(candidates[side]));
    const conflict: MergeConflict = { id: `m6-${hash({ kind, target, fields, candidates: views })}`, kind, target, fields,
      allowedChoices: allowed, candidates: views };
    this.conflicts.push(conflict); this.used.add(conflict.id);
    if (!Object.hasOwn(this.choices, conflict.id)) { this.unresolved.push(conflict); return undefined; }
    const choice = this.choices[conflict.id]!;
    if (!allowed.includes(choice)) { this.issues.push({ code: 'invalid-choice', target: conflict.id, message: '该冲突不允许此选择' }); return undefined; }
    return choice;
  }
  merge<T>(target: string, fields: readonly string[], values: Record<MergeSide, T>, kind: MergeConflictKind = 'field'): T {
    if (equal(values.local, values.remote)) return values.local;
    if (equal(values.local, values.base)) return values.remote;
    if (equal(values.remote, values.base)) return values.local;
    const choice = this.conflict(kind, target, fields, values);
    return values[choice && choice !== 'keep-both' ? choice : 'remote'];
  }
}
