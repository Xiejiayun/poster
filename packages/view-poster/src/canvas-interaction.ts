/** Synchronous bridge: a second touch must stop content editing before Konva
 * receives its compatibility touchstart, without waiting for a React render. */
export interface CanvasInteractionHandle {
  suspend(): void;
  resume(): void;
  cancel(): void;
  setPointerType(type: 'mouse' | 'touch' | 'pen'): void;
}
