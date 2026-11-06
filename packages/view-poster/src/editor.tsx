import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ownsWorkspaceClipboard, ownsWorkspaceKeyboard } from './editor-keyboard.js';
import { DialogFocusProvider, isVisibleFocusTarget } from './dialog-focus.js';
import { DialogFrame } from './dialog-frame.js';
import { LayerList, navigateRovingButtons } from './layer-list.js';
import type { CanvasInteractionHandle } from './canvas-interaction.js';
import { applyOperations, effectivePageSize, exportNativePoster, importNativePoster, parentIdOf, BUILTIN_FONTS, fontFamilyFor, fontWeightVariant, centerCrop, elementBase, newPosterId, worldTransform, pageIdOf, pageElementIds, multiplyTransform, posterLimitsForVersion, migratePosterElementToV4, builtinFontsForVersion, type LegacyPosterElement, type LocalAssetBytes, type PosterDraftSceneV4, type TextElementV4, type PathElementV4, type ShapeStyle, type PosterDraftScene, type PosterElement, type PosterOperation, type Transform } from '@unidocs/doctype-poster';
import type { HostImplementation } from '@unidocs/view-client';
import type { PosterSession } from './session.js';
import { isEffectivelyLocked } from './geometry.js';
import { useViewportCamera } from './use-viewport-camera.js';
import { screenToPage, type ViewportPoint } from './viewport-camera.js';
import { normalizeUpload, isUploadNormalizationRequiredError, validateAssets, pageResourceKey, textOverflows, missingGlyphs, type UploadOptions } from './render.js';
import { UploadOptionsDialog } from './upload-options-dialog.js';
import { PosterCanvas, type CanvasResourceState } from './poster-canvas.js';
import { createDesignDownload, isSvgDownloadBatchesRequiredError, resolvePageSelection, safeDownloadName, type DownloadFormat, type SvgDownloadPlan } from './export-options.js';
import { SvgDownloadDialog } from './svg-download-dialog.js';
import { createPdfEditorTask, type PdfEditorTask } from './pdf-editor-task.js';
import { PdfExportDialog } from './pdf-export-dialog.js';
import { normalizePdfSettings } from './print-settings.js';
import './pdf-export.css';
import { ExportPanel, type ExportPreferences } from './export-panel.js';
import { DesignCheckPanel, type DesignDiagnostic } from './design-check-panel.js';
import { ResizePanel } from './resize-panel.js';
import { CapacityPanel } from './capacity-panel.js';
import { BulkCreatePanel } from './bulk-create-panel.js';
import { TextEffects } from './text-effects.js';
import { captureStyle, pasteStyle, resizeDesign, movePageBefore, recolorPage, type StyleClipboard } from './design-actions.js';
import { WidgetsPanel } from './widgets-panel.js';
import { AssetGallery } from './asset-gallery.js';
import { PagePreview } from './page-preview.js';
import { ResourcePanel, TOOL_TABS } from './resource-panel.js';
import { createLibraryComponent, EDITABLE_COMPONENTS, type ComponentKind } from './component-library.js';
import { componentColors, componentElementIds, extractComponent, insertComponent, recolorComponent } from './editable-components.js';
import { applyLoadedTemplate, type TemplateApplication } from './template-loader.js';
import { applyLoadedIllustration } from './illustration-library.js';
import { loadFoodAssetCatalog, type FoodAssetPack } from './food-asset-pack.js';
import { applyFoodAsset } from './food-asset-library.js';
import { FoodAssetPanel } from './food-asset-panel.js';
import { svgDataUrl, SVG_RESOURCES, TEXT_PRESETS } from './library.js';
import { alignSelection, captureSelection, moveSelection, pasteSelection, selectionRoots, type Alignment, type EditorClipboard } from './editor-actions.js';
import { RichTextDialog } from './rich-text-dialog.js';
import { PathEditorDialog } from './path-editor-dialog.js';
import { MigrationReviewDialog } from './migration-review-dialog.js';
import { FontUploadPanel } from './font-upload-panel.js';
import { PaintControls } from './paint-controls.js';
import { importEditableSvg } from './svg-path-import.js';
import { validateFontSources } from './v4-text-resources.js';
import type { PreparedPosterImport } from './preview-transaction.js';
import './m4-editor.css';
import { decodePosterClipboard, encodePosterClipboard } from './system-clipboard.js';
import { writeNativeClipboardText } from './native-clipboard.js';
const MergePanel = React.lazy(() => import('./merge-panel.js'));

export interface EditorProps { session: PosterSession; host: HostImplementation; exportSignal?: AbortSignal; title: string; thumbnail?: boolean; compare?: boolean; focusIds?: string[]; markerIds?: string[]; onComment(ids: string[], pageId?: string): Promise<void> }
const EMPTY_IDS: string[] = [];
const COMPACT_QUERY = '(max-width: 700px), (max-width: 980px) and (max-height: 520px)';
const iconPaths: Record<string, string> = { palette: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 0-4h-1a2 2 0 0 1 0-4h5a4 4 0 0 0 4-4c0-4-5-6-9-6M7 8h.01M12 6h.01M6 13h.01M17 8h.01', pen: 'm4 16 12-12 4 4L8 20l-5 1zM13 7l4 4', chart: 'M3 3v18h18M7 16v-5M12 16V6M17 16V9', bulk: 'M8 3h13v13H8zM3 8v13h13M11 7h7M11 11h7', grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z', text: 'M4 5V3h16v2M12 3v18M8 21h8', shape: 'M3 3h10v10H3zM15 10a6 6 0 1 1-5 5', image: 'M3 3h18v18H3zM3 16l6-6 5 5 3-3 4 4M16 7h.01', layers: 'm12 3 10 6-10 6L2 9zM2 14l10 6 10-6M2 19l10 6 10-6', undo: 'M9 4 3 10l6 6M3 10h10a7 7 0 0 1 7 7', redo: 'm15 4 6 6-6 6M21 10H11a7 7 0 0 0-7 7', download: 'M12 3v12m-5-5 5 5 5-5M3 16v5h18v-5', check: 'm4 12 5 5L20 6', arrow: 'M4 12h16m-6-6 6 6-6 6' };
function Icon({ name }: { name: string }) { return <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={iconPaths[name] ?? iconPaths.grid}/></svg>; }

export function Editor(props: EditorProps) {
  const { session: s } = props;
  const [, refresh] = useState(0), [tab, setTab] = useState('templates'), [selected, select] = useState<string[]>([]);
  const [activePage, setActivePage] = useState(''), [snap, setSnap] = useState(true), [grid, setGrid] = useState(false), [presenting, setPresenting] = useState(false), [shortcuts, setShortcuts] = useState(false), [panels, setPanels] = useState(() => !window.matchMedia(COMPACT_QUERY).matches), [inspector, setInspector] = useState(() => !window.matchMedia(COMPACT_QUERY).matches);
  const [compact, setCompact] = useState(() => window.matchMedia(COMPACT_QUERY).matches);
  const [shortViewport, setShortViewport] = useState(() => window.matchMedia('(max-height: 520px)').matches);
  const [railFocus, setRailFocus] = useState('templates'), [pageFocus, setPageFocus] = useState('');
  const resourcesTrigger = useRef<HTMLButtonElement>(null), inspectorTrigger = useRef<HTMLButtonElement>(null);
  const panelOpener = useRef<HTMLElement | null>(null), requestedPanel = useRef<'resources' | 'inspector' | null>(null), lastPanel = useRef<'resources' | 'inspector'>('resources');
  const dialogReturnTarget = useRef<HTMLElement | null>(null), canvasInteraction = useRef<CanvasInteractionHandle | null>(null);
  const designCheckTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const width = window.matchMedia(COMPACT_QUERY), height = window.matchMedia('(max-height: 520px)');
    const resize = () => { setCompact(width.matches); setShortViewport(height.matches); };
    width.addEventListener('change', resize); height.addEventListener('change', resize);
    return () => { width.removeEventListener('change', resize); height.removeEventListener('change', resize); };
  }, []);
  const openPanel = (kind: 'resources' | 'inspector', trigger?: HTMLElement, nextTab = tab) => {
    if (kind === 'resources' && compact && inspectorInputPending) return;
    panelOpener.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    requestedPanel.current = kind; lastPanel.current = kind;
    if (kind === 'resources') { setTab(nextTab); setPanels(true); if (compact) setInspector(false); }
    else { setInspector(true); if (compact) setPanels(false); }
    queueMicrotask(() => { if (requestedPanel.current === kind) { requestedPanel.current = null; document.getElementById(`poster-${kind}-heading`)?.focus(); } });
  };
  const closePanel = (kind: 'resources' | 'inspector') => {
    if (kind === 'inspector' && inspectorInputPending) return;
    if (kind === 'resources') setPanels(false); else setInspector(false);
    queueMicrotask(() => { const trigger = panelOpener.current; (isVisibleFocusTarget(trigger) ? trigger : kind === 'resources' ? resourcesTrigger.current : inspectorTrigger.current)?.focus(); });
  };
  useLayoutEffect(() => {
    const pending = requestedPanel.current; if (!pending) return; requestedPanel.current = null;
    document.getElementById(`poster-${pending}-heading`)?.focus();
  }, [panels, inspector, tab]);
  const panelEscape = (event: React.KeyboardEvent, kind: 'resources' | 'inspector') => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); event.stopPropagation(); closePanel(kind); }
  };
  const [migration, setMigration] = useState<PreparedPosterImport | null>(null);
  useEffect(() => () => { if (migration) s.cancelPreparedImport(migration); }, [migration, s]);
  const [localEdit, setLocalEdit] = useState<{ id: string; scene: PosterDraftSceneV4; bytes: LocalAssetBytes; pageId: string; canonical: string; base: number; host: HostImplementation; session: PosterSession } | null>(null);
  const vectorInput = useRef<HTMLInputElement>(null);
  const pasteGeneration = useRef(0), pasteBusy = useRef(false);
  const [styleClipboard, setStyleClipboard] = useState<StyleClipboard | null>(null), [fitContent, setFitContent] = useState(false), [exportSettings, setExportSettings] = useState(false);
  const [designChecks, setDesignChecks] = useState(false), [resizeOpen, setResizeOpen] = useState(false);
  const [svgPlan, setSvgPlan] = useState<{ plan: SvgDownloadPlan; sourceLabel: string; pageLabels: string[][] } | null>(null);
  useEffect(() => () => svgPlan?.plan.release(), [svgPlan]);
  const [pdfTask, setPdfTask] = useState<PdfEditorTask | null>(null);
  const pdfTaskRef = useRef<PdfEditorTask | null>(null), pdfPreferencesSession = useRef(s);
  const exportContext = useRef({ session: s, host: props.host, signal: props.exportSignal });
  exportContext.current = { session: s, host: props.host, signal: props.exportSignal };
  useEffect(() => { setPdfTask(null); return () => { pdfTaskRef.current?.cancel(); pdfTaskRef.current = null; }; }, [s, props.host, props.exportSignal]);
  const [exportPreferences, setExportPreferences] = useState<ExportPreferences>({ scope: 'default', range: '', transparent: false, quality: .94 });
  const draggedPage = useRef<string | null>(null);
  const draggedResource = useRef<{ data: string; source: Element; surface: Element; scope: object; scene: PosterDraftScene; end: () => void } | null>(null);
  const clearResourceDrag = () => { const drag = draggedResource.current; draggedResource.current = null; drag?.source.removeEventListener('dragend', drag.end); };
  useEffect(() => () => clearResourceDrag(), []);
  const [dragOver, setDragOver] = useState(false);
  const [loadingTemplate, setLoadingTemplate] = useState<string | null>(null);
  const templateLoading = useRef(false);
  const [loadingIllustration, setLoadingIllustration] = useState<string | null>(null);
  const illustrationAbort = useRef<AbortController | null>(null);
  const [foodPack, setFoodPack] = useState<FoodAssetPack | null>(null), [loadingFoodCatalog, setLoadingFoodCatalog] = useState(false), [foodCatalogError, setFoodCatalogError] = useState(''), [loadingFoodAsset, setLoadingFoodAsset] = useState<string | null>(null);
  const [foodCatalogAttempt, setFoodCatalogAttempt] = useState(0);
  const foodCatalogAbort = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    setFoodPack(null); setFoodCatalogError(''); setLoadingFoodCatalog(false);
    if (props.thumbnail || props.compare) return;
    const abort = new AbortController(); foodCatalogAbort.current = abort; setLoadingFoodCatalog(true);
    void loadFoodAssetCatalog(s.host, { signal: abort.signal }).then(pack => {
      if (abort.signal.aborted) return;
      clearResourceDrag(); setFoodPack(pack);
    }, reason => { if (!abort.signal.aborted) setFoodCatalogError(reason instanceof Error ? reason.message : String(reason)); })
      .finally(() => { if (foodCatalogAbort.current === abort) { foodCatalogAbort.current = null; setLoadingFoodCatalog(false); } });
    return () => { abort.abort(); if (foodCatalogAbort.current === abort) foodCatalogAbort.current = null; };
  }, [s, props.host, props.thumbnail, props.compare, foodCatalogAttempt]);
  const [drawMode, setDrawMode] = useState(false), [brushColor, setBrushColor] = useState('#8b3dff'), [brushWidth, setBrushWidth] = useState(8);
  const [format, setFormat] = useState('png'), [multiplier, setMultiplier] = useState(1), [exporting, setExporting] = useState(false), [notice, setNotice] = useState(''), [editing, setEditing] = useState(false), [text, setText] = useState(''), [composing, setComposing] = useState(false), [replacement, setReplacement] = useState(false), [canvasEditing, setCanvasEditing] = useState(false), [discardConfirm, setDiscardConfirm] = useState(false);
  const inspectorInputPending = editing && !canvasEditing;
  useLayoutEffect(() => {
    if (!compact || !panels || !inspector) return;
    const focused = document.activeElement?.closest('[data-editor-panel]')?.getAttribute('data-editor-panel');
    // Keep an unfinished native text input mounted, including during composition.
    // Removing it does not dispatch blur, so it cannot stand in for commitText.
    if (inspectorInputPending || (focused ?? lastPanel.current) === 'inspector') setPanels(false); else setInspector(false);
  }, [compact, panels, inspector, inspectorInputPending]);
  const imageInput = useRef<HTMLInputElement>(null), nativeInput = useRef<HTMLInputElement>(null), componentInput = useRef<HTMLInputElement>(null);
  const [discardError, setDiscardError] = useState(''), [discarding, setDiscarding] = useState(false);
  const [uploadOptions, setUploadOptions] = useState(false), [uploadDialog, setUploadDialog] = useState<{ filename: string; reason: string } | null>(null);
  // Keep the currently visible modal until its owner closes it; async results wait their turn.
  const activeModal = useRef('');
  const modals = { localEdit: !!localEdit, migration: !!migration, designChecks, resizeOpen, exportSettings, uploadDialog: !!uploadDialog, svgPlan: !!svgPlan, pdfTask: !!pdfTask, discardConfirm, shortcuts };
  if (!modals[activeModal.current as keyof typeof modals]) activeModal.current = Object.keys(modals).find(key => modals[key as keyof typeof modals]) ?? '';
  const modalKind = activeModal.current, modalOpen = !!modalKind;
  useLayoutEffect(() => { if (modalOpen) dialogReturnTarget.current = null; }, [modalOpen]);
  const uploadPending = useRef<((value: UploadOptions | null) => void) | null>(null), uploadAbort = useRef<AbortController | null>(null), uploadGeneration = useRef(0);
  useEffect(() => s.subscribe(() => refresh(value => value + 1)), [s]);
  useEffect(() => { if (props.focusIds?.length) { select(props.focusIds); const page = pageIdOf(s.scene, props.focusIds[0]); if (page) setActivePage(page); } }, [props.focusIds]);
  const scene = s.scene, pageId = scene.pages[activePage] ? activePage : scene.pageOrder[0], page = scene.pages[pageId], pageSize = effectivePageSize(scene, pageId), id = selected[0], e = scene.elements[id];
  useEffect(() => {
    const changedSession = pdfPreferencesSession.current !== s; pdfPreferencesSession.current = s;
    setExportPreferences(value => {
      if (!value.pdf) return value;
      const entries = Object.entries(value.pdf.perPage), kept = changedSession ? [] : entries.filter(([id]) => Object.hasOwn(scene.pages, id));
      return kept.length === entries.length ? value : { ...value, pdf: { ...value.pdf, perPage: Object.fromEntries(kept) } };
    });
  }, [s, scene.pageOrder]);
  useEffect(() => {
    select(ids => {
      const next = ids.filter(elementId => scene.elements[elementId] && pageIdOf(scene, elementId) === pageId);
      return next.length === ids.length ? ids : next;
    });
  }, [scene, pageId]);
  const locked = e ? isEffectivelyLocked(scene, id) : false;
  useEffect(() => { s.pendingInput = editing || composing || localEdit?.session === s; return () => { s.pendingInput = false; }; }, [editing, composing, localEdit, s]);
  const readonly = s.readOnly || s.loading || s.preparing || s.recoveryBlocked || props.thumbnail || props.compare;
  const hasToolPanel = !readonly && !presenting && (panels || inspector);
  const panelPrimary = compact && shortViewport && hasToolPanel && !(editing && canvasEditing);
  const uploadContext = useRef({ session: s, pageId, selectedId: id, blocked: !!readonly || presenting });
  uploadContext.current = { session: s, pageId, selectedId: id, blocked: !!readonly || presenting };
  useLayoutEffect(() => {
    setLoadingIllustration(null); setLoadingFoodAsset(null);
    return () => { illustrationAbort.current?.abort(); illustrationAbort.current = null; };
  }, [s, props.host, pageId, readonly, presenting]);
  useEffect(() => {
    setUploadDialog(null);
    return () => { uploadGeneration.current++; uploadAbort.current?.abort(); uploadPending.current?.(null); uploadPending.current = null; };
  }, [s, pageId]);
  const clipboardContext = useRef({ pageId, blocked: false });
  clipboardContext.current = { pageId, blocked: !!readonly || presenting || modalOpen || editing || composing || !!loadingTemplate };
  useEffect(() => { pasteGeneration.current++; return () => { pasteGeneration.current++; }; }, [s, pageId]);
  const act = (fn: () => unknown) => { try { const result = fn(); if (result instanceof Promise) void result.catch(error => setNotice(String(error.message ?? error))); } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); } };
  const op = (...operations: PosterOperation[]): boolean => { try { s.apply(operations.map(operation => operation.type === 'addElement' && s.scene.schemaVersion === 4 && !('blendMode' in operation.element) ? { ...operation, element: migratePosterElementToV4(operation.element) } : operation)); return true; } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); return false; } };
  const choose = (ids: string[]) => { setEditing(false); select(ids); };
  const dismissResources = () => { if (window.innerWidth <= 980) { setPanels(false); queueMicrotask(() => viewport.current?.focus()); } };
  const canvasHitTest = useRef<((point: ViewportPoint) => boolean) | null>(null);
  const [canvasResources, setCanvasResources] = useState<CanvasResourceState | null>(null);
  const [resourceRetry, setResourceRetry] = useState(0);
  let resourceKey = '';
  try { resourceKey = pageResourceKey(scene, s.bytes, pageId); } catch { /* Canvas reports the resource error and offers retry. */ }
  const canvasReady = canvasResources?.status === 'ready' && canvasResources.pageId === pageId && canvasResources.key === resourceKey;
  const interactionScope = useMemo(() => ({}), [s, props.host, pageId, s.baseVersionIdx, s.host, localEdit]);
  const navigation = useViewportCamera(pageSize, editing || composing || modalOpen || !!props.thumbnail, presenting, point => canvasHitTest.current?.(point) ?? false, { interaction: canvasInteraction, scope: interactionScope });
  const { viewport, camera, size: viewportSize, fit, setZoom } = navigation, zoom = camera.zoom;
  useEffect(() => { if (props.focusIds?.length) fit(); }, [props.focusIds]);
  const glyphs = useMemo(() => canvasReady ? missingGlyphs(scene, pageId, canvasResources?.textLayouts) : [], [scene, pageId, canvasReady, canvasResources?.version]);
  const overflow = useMemo(() => canvasReady ? textOverflows(scene, pageId, canvasResources?.textLayouts) : [], [scene, pageId, canvasReady, canvasResources?.version]);
  const placeholders = useMemo(() => pageElementIds(scene, pageId).map(elementId => scene.elements[elementId]).filter(item => item.slot?.state === 'placeholder'), [scene, pageId]);
  const beginLocalEdit = (elementId: string) => {
    if (s.scene.schemaVersion !== 4 || readonly || isEffectivelyLocked(s.scene, elementId) || s.pendingInput) return;
    select([elementId]); setLocalEdit({ id: elementId, scene: structuredClone(s.scene), bytes: Object.fromEntries(Object.entries(s.bytes).map(([id, bytes]) => [id, bytes.slice()])), pageId, canonical: JSON.stringify(s.scene), base: s.baseVersionIdx, host: s.host, session: s });
  };
  const staleLocalEdit = !!localEdit && (s !== localEdit.session || s.baseVersionIdx !== localEdit.base || s.host !== localEdit.host || JSON.stringify(s.scene) !== localEdit.canonical);
  const backupLocalEdit = async (element: TextElementV4 | PathElementV4) => {
    if (!localEdit) throw new Error('未完成编辑已关闭');
    const scene = { ...localEdit.scene, elements: { ...localEdit.scene.elements, [localEdit.id]: element } };
    const bytes = await exportNativePoster(scene, localEdit.bytes, { validateFontSources });
    await props.host.download({ filename: '未完成编辑备份.poster', contentType: 'application/octet-stream', bytes: Uint8Array.from(bytes).buffer });
  };
  const commitLocalEdit = (element: TextElementV4 | PathElementV4) => {
    if (!localEdit || s !== localEdit.session || s.readOnly || s.loading || s.preparing || s.baseVersionIdx !== localEdit.base || s.host !== localEdit.host || JSON.stringify(s.scene) !== localEdit.canonical) throw new Error('编辑期间文档已改变，请关闭并重新编辑');
    s.pendingInput = false;
    try { s.replace({ ...localEdit.scene, elements: { ...localEdit.scene.elements, [localEdit.id]: element } }); setLocalEdit(null); }
    catch (error) { s.pendingInput = true; throw error; }
  };
  const reviewImport = (candidate: PreparedPosterImport) => {
    if (candidate.needsTextLayoutReview) setMigration(candidate);
    else { s.applyPreparedImport(candidate); choose([]); }
  };
  const beginText = (elementId: string) => { if (s.scene.schemaVersion === 4) { beginLocalEdit(elementId); return; } const element = s.scene.elements[elementId]; if (!readonly && element.type === 'text' && !isEffectivelyLocked(s.scene, elementId)) { select([elementId]); setText(element.text); setCanvasEditing(true); setEditing(true); } };
  const commitText = () => { if (!composing && editing && e?.type === 'text') { if (text !== e.text && !op({ type: 'updateText', elementId: id, text })) return; setEditing(false); } };
  const style = (patch: Record<string, unknown>) => {
    if (e?.type !== 'text' || !('defaultStyle' in e)) return op({ type: 'updateStyle', elementId: id, patch });
    const inline = Object.fromEntries(Object.entries(patch).filter(([key]) => ['fontId', 'fontSize', 'fill', 'letterSpacing', 'italic', 'underline', 'strikethrough'].includes(key)));
    const paragraph = Object.fromEntries(Object.entries(patch).filter(([key]) => ['align', 'verticalAlign', 'lineHeight'].includes(key)));
    const rest = Object.fromEntries(Object.entries(patch).filter(([key]) => !(key in inline) && !(key in paragraph)));
    return op(...(Object.keys(inline).length ? [{ type: 'setTextStyle' as const, elementId: id, patch: inline }] : []), ...(Object.keys(paragraph).length ? [{ type: 'setTextParagraph' as const, elementId: id, patch: paragraph }] : []), ...(Object.keys(rest).length ? [{ type: 'updateStyle' as const, elementId: id, patch: rest }] : []));
  };
  const add = (kind: 'text' | ShapeStyle['kind'], preset?: typeof TEXT_PRESETS[number], point?: { x: number; y: number }) => {
    const elementId = newPosterId(), base = elementBase(kind === 'text' ? '新文字' : kind === 'ellipse' ? '圆形' : kind === 'line' ? '线条' : '矩形', kind === 'text' ? 480 : 220, kind === 'text' ? 120 : kind === 'line' ? 1 : 220, 150, 150);
    const margin = Math.min(80, pageSize.width * .08, pageSize.height * .08); const availableWidth = pageSize.width - margin * 2, availableHeight = pageSize.height - margin * 2; base.width = Math.min(base.width, availableWidth); base.height = Math.min(base.height, availableHeight); if (preset) { base.width = Math.min(availableWidth, 700); base.height = Math.min(availableHeight, Math.max(100, preset.fontSize * 2.8)); base.name = preset.name; } base.transform[4] = (pageSize.width - base.width) / 2; base.transform[5] = (pageSize.height - base.height) / 2;
    if (point) { base.transform[4] = Math.max(0, Math.min(pageSize.width - base.width, point.x - base.width / 2)); base.transform[5] = Math.max(0, Math.min(pageSize.height - base.height, point.y - base.height / 2)); }
    const legacyElement: LegacyPosterElement = kind === 'text' ? { ...base, type: 'text', text: preset?.text ?? '输入你的文字', fontId: preset?.fontId ?? (preset?.bold ? 'noto-bold' : 'noto-regular'), fontSize: Math.min(preset?.fontSize ?? 42, base.width / 8, base.height / 2), fill: preset?.fill ?? '#252234', lineHeight: preset?.lineHeight ?? 1.25, letterSpacing: preset?.letterSpacing ?? 0, align: 'left', verticalAlign: 'top' } : { ...base, type: 'shape', kind, fill: kind === 'line' ? 'transparent' : '#8b5cf6', stroke: '#252234', strokeWidth: kind === 'line' ? 3 : 0, cornerRadius: 0 };
    const element = scene.schemaVersion === 4 ? migratePosterElementToV4(legacyElement) : legacyElement;
    act(() => s.replace(applyOperations({ ...scene, fonts: kind === 'text' ? { ...builtinFontsForVersion(scene.schemaVersion), ...scene.fonts } : scene.fonts } as PosterDraftScene, [{ type: 'addElement', pageId, elementId, element }]))); choose([elementId]); dismissResources();
  };
  const findParent = (elementId: string) => Object.entries(scene.pages).find(([, value]) => value.childIds.includes(elementId))?.[0] ?? Object.entries(scene.elements).find(([, value]) => value.type === 'group' && value.childIds.includes(elementId))?.[0];
  const reorder = (direction: number) => { if (!e) return; const parentId = findParent(id)!; const parent = scene.pages[parentId] ?? scene.elements[parentId]; if (!('childIds' in parent)) return; const ids = [...parent.childIds], old = ids.indexOf(id), next = Math.min(ids.length - 1, Math.max(0, old + direction)); ids.splice(old, 1); ids.splice(next, 0, id); op({ type: 'reorderElements', parentId, childIds: ids }); };
  const paste = (source: EditorClipboard) => {
    if (!source.ids.length) return;
    act(async () => { const preview = s.captureScenePreview(); try { const result = pasteSelection(preview.scene, pageId, source, 24, preview.bytes, preview.resources); await s.applyResourceScenePreview(preview.basis, result.scene, result.bytes); choose(result.ids); } catch (reason) { s.releaseScenePreview(preview.basis); throw reason; } });
  };
  const duplicate = () => { if (selected.length && !selected.some(id => isEffectivelyLocked(scene, id))) paste(captureSelection(scene, s.bytes, selected)); };
  const changePage = (next: string) => { if (templateLoading.current) { setNotice('正在载入模板，请稍候'); return; } if (composing || editing) { setNotice('请先完成文字输入，再切换页面'); return; } setActivePage(next); choose([]); };
  const locateDiagnostic = (finding: DesignDiagnostic) => {
    if (editing || composing || templateLoading.current) { setNotice('请先完成当前编辑，再定位检查结果'); return; }
    if (pageIdOf(s.scene, finding.elementId) !== finding.pageId) { setNotice('设计已改变，请重新检查'); return; }
    setActivePage(finding.pageId); choose([finding.elementId]); setInspector(true); dismissResources(); setDesignChecks(false);
    dialogReturnTarget.current = viewport.current; fit();
  };
  const addPage = () => { const next = newPosterId('page'); if (op({ type: 'addPage', pageId: next, name: '新页面', afterPageId: pageId, background: '#ffffff' })) changePage(next); };
  const duplicatePage = () => { const next = newPosterId('page'); const elementIdMap = Object.fromEntries(pageElementIds(scene, pageId).map(id => [id, newPosterId()])); if (op({ type: 'duplicatePage', pageId, newPageId: next, elementIdMap })) changePage(next); };
  const flip = (axis: 'x' | 'y') => op(...selectionRoots(scene, selected).map(elementId => { const item = scene.elements[elementId]; return { type: 'setTransform' as const, elementId, transform: multiplyTransform(item.transform, axis === 'x' ? [-1, 0, 0, 1, item.width, 0] : [1, 0, 0, -1, 0, item.height]) }; }));
  const align = (alignment: Alignment) => act(() => op(...alignSelection(scene, selected, alignment)));
  const groupSelection = () => { const groupId = newPosterId('group'); if (op({ type: 'groupElements', elementIds: selectionRoots(scene, selected), groupId })) choose([groupId]); };
  const applyPalette = (colors: readonly string[]) => act(() => s.replace(recolorPage(scene, pageId, colors)));
  const applyTemplate = (templateId: string, application?: TemplateApplication) => act(async () => {
    if (templateLoading.current) return;
    if (illustrationAbort.current) throw new Error('正在添加素材，请稍候');
    if (editing || composing) throw new Error('请先完成文字输入，再应用模板');
    templateLoading.current = true; setLoadingTemplate(templateId);
    try {
      const nextPage = await applyLoadedTemplate(s, pageId, templateId, application);
      choose([]); setActivePage(nextPage);
      setNotice(application?.mode === 'insert-pages' ? '已添加模板页面，可逐页编辑或一次撤销' : '已应用模板，文字、图片与装饰均可继续编辑');
      dismissResources();
    } finally { templateLoading.current = false; setLoadingTemplate(null); }
  });
  useEffect(() => {
    const unavailable = () => clipboardContext.current.blocked || templateLoading.current || s.readOnly || s.loading || s.preparing || s.pendingInput;
    const report = (error: unknown) => setNotice(error instanceof Error ? error.message : String(error));
    const copy = (event: ClipboardEvent) => {
      if (unavailable() || !ownsWorkspaceClipboard(event, viewport.current) || !selected.length || window.getSelection()?.toString()) return;
      event.preventDefault();
      try {
        // Validate a cut before touching either the system clipboard or the source design.
        const cutScene = event.type === 'cut' ? applyOperations(s.scene, [{ type: 'deleteElements', elementIds: selectionRoots(s.scene, selected) }]) : null;
        const payload = encodePosterClipboard(s.scene, s.bytes, selected);
        // The nested native copy targets a textarea, so workspace ownership leaves it alone.
        writeNativeClipboardText(viewport.current!.ownerDocument, payload);
        if (cutScene) { s.replace(cutScene); choose([]); }
        setNotice(cutScene ? '已剪切，可粘贴到其他项目；可撤销剪切' : '已复制，可粘贴到其他项目');
      } catch (error) { report(error); }
    };
    const onPaste = (event: ClipboardEvent) => {
      if (unavailable() || !ownsWorkspaceClipboard(event, viewport.current)) return;
      let source: EditorClipboard | null; const payload = event.clipboardData?.getData('text/plain') ?? '';
      try { source = decodePosterClipboard(payload); }
      catch (error) { event.preventDefault(); report(error); return; }
      // Unrelated system clipboard content must never replay an old element selection.
      if (!source) return;
      event.preventDefault();
      if (pasteBusy.current) { setNotice('正在载入剪贴板图片，请稍候'); return; }
      pasteBusy.current = true;
      const generation = pasteGeneration.current, targetPage = clipboardContext.current.pageId;
      act(async () => {
        let preview: ReturnType<PosterSession['captureScenePreview']> | undefined;
        try {
          preview = s.captureScenePreview();
          await validateAssets(source.scene, source.bytes);
          await validateFontSources(source.scene, source.bytes);
          if (generation !== pasteGeneration.current || targetPage !== clipboardContext.current.pageId || unavailable()) throw new Error('页面或编辑状态已改变，请在目标页面重新粘贴');
          // Decode first, then merge into the latest draft in one undoable operation.
          const result = pasteSelection(preview.scene, targetPage, source, 24, preview.bytes, preview.resources);
          if (result.needsTextLayoutReview) { reviewImport(await s.prepareTransferImport(preview.basis, result.scene, result.bytes, { format: 'clipboard', payload: new TextEncoder().encode(payload) })); return; }
          await s.applyResourceScenePreview(preview.basis, result.scene, result.bytes); choose(result.ids);
          setNotice('已粘贴到当前页面，可撤销');
        } catch (reason) { if (preview) s.releaseScenePreview(preview.basis); throw reason; } finally { pasteBusy.current = false; }
      });
    };
    window.addEventListener('copy', copy); window.addEventListener('cut', copy); window.addEventListener('paste', onPaste);
    return () => { window.removeEventListener('copy', copy); window.removeEventListener('cut', copy); window.removeEventListener('paste', onPaste); };
  }, [s, selected]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (modalOpen || !ownsWorkspaceKeyboard(event, viewport.current)) return;
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && event.key.toLowerCase() === 's') { event.preventDefault(); if (!readonly && !s.saving && !exporting && !editing && !composing) act(() => s.save()); return; }
      if (event.key === 'Escape') { setPresenting(false); setShortcuts(false); setDrawMode(false); choose([]); return; }
      if (presenting && ['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); const index = scene.pageOrder.indexOf(pageId) + (event.key === 'ArrowRight' ? 1 : -1); if (scene.pageOrder[index]) changePage(scene.pageOrder[index]); return; }
      if (readonly || presenting || exportSettings) return;
      if (modifier && event.key.toLowerCase() === 'z') { event.preventDefault(); act(() => event.shiftKey ? s.redo() : s.undo()); }
      else if (modifier && event.key.toLowerCase() === 'y') { event.preventDefault(); act(() => s.redo()); }
      else if (modifier && event.key.toLowerCase() === 'd') { event.preventDefault(); duplicate(); }
      else if (modifier && event.key.toLowerCase() === 'a') { event.preventDefault(); choose(page.childIds.filter(id => !scene.elements[id].hidden)); }
      else if (modifier && event.key.toLowerCase() === 'g') { event.preventDefault(); if (event.shiftKey && e?.type === 'group') { if (op({ type: 'ungroupElements', elementId: id })) choose([]); } else if (selected.length > 1) groupSelection(); }
      else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); if (selected.length && op({ type: 'deleteElements', elementIds: selectionRoots(scene, selected) })) choose([]); }
      else if (e && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); const step = event.shiftKey ? 10 : 1; op(...moveSelection(scene, selected, event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0, event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0)); }
      else if (!modifier && event.key.toLowerCase() === 't') add('text');
      else if (!modifier && event.key.toLowerCase() === 'r') add('rect');
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [scene, selected, readonly, presenting, pageId, editing, composing, modalOpen, exporting]);
  const insertLibrary = (kind: ComponentKind, componentId: string, point?: { x: number; y: number }) => act(() => {
    if (readonly || s.pendingInput) throw new Error('请先完成文字输入，再添加组件');
    const item = EDITABLE_COMPONENTS.find(item => item.kind === kind && item.id === componentId);
    const result = insertComponent(s.scene, pageId, createLibraryComponent(kind, componentId, s.scene.schemaVersion), {}, s.bytes, point, item?.name);
    s.replace(result.scene, result.bytes); choose(result.ids); dismissResources(); setNotice('已添加可编辑组合，可在属性中选择文字和部件');
  });
  const importComponentFile = async (file: File, point?: { x: number; y: number }) => {
    if (readonly || s.pendingInput) throw new Error('请先完成文字输入，再导入组件');
    if (file.size > 16 * 1024 * 1024) throw new Error('组件文件不能超过 16 MiB');
    const preview = s.captureScenePreview();
    try {
      const payload = new Uint8Array(await file.arrayBuffer()), source = await importNativePoster(payload, { validateFontSources });
      await validateAssets(source.scene, source.assets);
      // The captured basis rejects changes made while the external file was read.
      if (s.readOnly || s.loading || s.pendingInput) throw new Error('当前不可导入组件，请完成输入后重试');
      const result = insertComponent(preview.scene, pageId, source.scene, source.assets, preview.bytes, point, file.name.replace(/\.poster$/i, ''), preview.resources);
      if (result.needsTextLayoutReview) { reviewImport(await s.prepareTransferImport(preview.basis, result.scene, result.bytes, { format: 'component', payload })); return; }
      await s.applyResourceScenePreview(preview.basis, result.scene, result.bytes); choose(result.ids); dismissResources(); setNotice('组件已导入当前页面，可继续编辑');
    } catch (reason) { s.releaseScenePreview(preview.basis); throw reason; }
  };
  const importNativeFile = async (file: File) => {
    if (readonly || s.pendingInput || localEdit || migration) throw new Error('请先完成当前编辑，再导入文件');
    if (file.size > 16 * 1024 * 1024) throw new Error('原生文件不能超过 16 MiB');
    const preview = s.captureScenePreview();
    try {
      const payload = new Uint8Array(await file.arrayBuffer());
      if (!s.isScenePreviewCurrent(preview.basis)) throw new Error('文件读取期间文档已改变，请重新导入');
      s.releaseScenePreview(preview.basis);
      reviewImport(await s.prepareNativeImport(payload));
    } finally { s.releaseScenePreview(preview.basis); }
  };
  const exportComponent = async () => {
    if (editing || composing) throw new Error('请先完成文字输入，再导出组件');
    await s.whenReady(); setExporting(true);
    try {
      const result = extractComponent(s.scene, s.bytes, selected), bytes = await exportNativePoster(result.scene, result.bytes);
      await props.host.download({ bytes: Uint8Array.from(bytes).buffer, filename: safeDownloadName(result.name) + '.poster', contentType: 'application/vnd.unidocs.poster+json' });
      setNotice('所选组件已导出，可从文字、图标或标签面板导入其他设计');
    } finally { setExporting(false); }
  };
  const insertAsset = (assetId: string, point?: { x: number; y: number }) => { const asset = scene.assets[assetId]; if (!asset) return; const ratio = Math.min(1, pageSize.width * .6 / asset.width, pageSize.height * .6 / asset.height), width = asset.width * ratio, height = asset.height * ratio, elementId = newPosterId(); if (op({ type: 'addElement', pageId, elementId, element: { ...elementBase('图片副本', width, height, Math.max(0, Math.min(pageSize.width - width, (point?.x ?? pageSize.width / 2) - width / 2)), Math.max(0, Math.min(pageSize.height - height, (point?.y ?? pageSize.height / 2) - height / 2))), ...(scene.schemaVersion === 4 ? { blendMode: 'normal' as const } : {}), type: 'image', assetId, fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } } })) { choose([elementId]); dismissResources(); } };
  const insertSvg = async (resource: typeof SVG_RESOURCES[number], point?: { x: number; y: number }) => {
    const image = new Image(); image.src = svgDataUrl(resource.svg); await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = resource.width; canvas.height = resource.height;
    const context = canvas.getContext('2d'); if (!context) throw new Error('浏览器不支持画布'); context.drawImage(image, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('素材转换失败')), 'image/png'));
    await upload(new File([blob], `${resource.name}.png`, { type: 'image/png' }), false, point, 'catalog-svg');
  };
  const insertIllustration = async (resourceId: string, point?: { x: number; y: number }) => {
    if (readonly || presenting || s.pendingInput) throw new Error('请先完成文字输入，并确认当前设计可编辑');
    if (illustrationAbort.current || templateLoading.current) throw new Error('正在载入素材或模板，请稍候');
    const abort = new AbortController(); illustrationAbort.current = abort; setLoadingIllustration(resourceId);
    try {
      const elementId = await applyLoadedIllustration(s, pageId, resourceId, { point, signal: abort.signal });
      if (abort.signal.aborted) return;
      choose([elementId]); setNotice('透明插画已添加，可独立移动、缩放和旋转'); dismissResources();
    } catch (error) { if (!abort.signal.aborted) throw error; }
    finally { if (illustrationAbort.current === abort) { illustrationAbort.current = null; setLoadingIllustration(null); } }
  };
  const insertFoodAsset = async (resourceId: string, point?: { x: number; y: number }) => {
    if (readonly || presenting || s.pendingInput) throw new Error('请先完成文字输入，并确认当前设计可编辑');
    if (!foodPack) throw new Error('餐饮素材库尚未加载，请稍候或重试');
    if (illustrationAbort.current || templateLoading.current || foodCatalogAbort.current) throw new Error('正在载入素材或模板，请稍候');
    const abort = new AbortController(); illustrationAbort.current = abort; setLoadingFoodAsset(resourceId);
    try {
      const elementId = await applyFoodAsset(s, pageId, foodPack, resourceId, { point, signal: abort.signal });
      if (abort.signal.aborted) return;
      choose([elementId]); setNotice('餐饮素材已添加，可独立移动、缩放和旋转'); dismissResources();
    } catch (error) { if (!abort.signal.aborted) throw error; }
    finally { if (illustrationAbort.current === abort) { illustrationAbort.current = null; setLoadingFoodAsset(null); } }
  };
  const upload = async (file: File, replace = replacement, point?: { x: number; y: number }, source: 'user-file' | 'catalog-svg' = 'user-file') => {
    if (readonly || presenting || s.pendingInput) throw new Error('请先完成文字输入，并确认当前设计可编辑');
    uploadAbort.current?.abort(); uploadPending.current?.(null); uploadPending.current = null;
    const abort = new AbortController(), generation = ++uploadGeneration.current; uploadAbort.current = abort;
    const before = s.scene, beforeContent = JSON.stringify(before), targetId = replace && e?.type === 'image' ? id : null;
    const chooseOptions = (reason: string) => new Promise<UploadOptions | null>(resolve => { uploadPending.current = resolve; setUploadDialog({ filename: file.name, reason }); });
    let normalized: Awaited<ReturnType<typeof normalizeUpload>>;
    try {
      if (source === 'catalog-svg') {
        // Catalog SVGs are generated here; browser-added PNG profiles are not a user upload choice.
        // Normalize inside this transaction so cancellation and stale-target checks still apply.
        normalized = await normalizeUpload(file, { strategy: 'normalize', mediaType: 'image/png', signal: abort.signal });
      } else if (uploadOptions) {
        const options = await chooseOptions('已选择调整尺寸或压缩图片。'); if (!options) return;
        normalized = await normalizeUpload(file, { ...options, signal: abort.signal });
      } else {
        try { normalized = await normalizeUpload(file, { signal: abort.signal }); }
        catch (error) {
          if (!isUploadNormalizationRequiredError(error)) throw error;
          const options = await chooseOptions(error.message); if (!options) return;
          normalized = await normalizeUpload(file, { ...options, signal: abort.signal });
        }
      }
    } catch (error) { if (abort.signal.aborted) return; throw error; }
    finally { if (generation === uploadGeneration.current) { setUploadDialog(null); uploadPending.current = null; uploadAbort.current = null; } }
    if (abort.signal.aborted || generation !== uploadGeneration.current) return;
    const context = uploadContext.current;
    if (context.session !== s || context.pageId !== pageId || context.blocked || s.pendingInput || s.scene !== before || JSON.stringify(s.scene) !== beforeContent || (targetId && context.selectedId !== targetId)) throw new Error('图片处理期间设计、页面或选中图层已变化，请重新上传');
    const assetId = newPosterId('asset');
    const { bytes, ...asset } = normalized;
    if (targetId) s.apply([{ type: 'replaceImage', elementId: targetId, assetId, asset }], { [assetId]: bytes });
    else {
      const elementId = newPosterId(), ratio = Math.min(1, pageSize.width * .6 / asset.width, pageSize.height * .6 / asset.height), width = asset.width * ratio, height = asset.height * ratio;
      const element: PosterElement = { ...elementBase(file.name, width, height, Math.max(0, Math.min(pageSize.width - width, (point?.x ?? pageSize.width / 2) - width / 2)), Math.max(0, Math.min(pageSize.height - height, (point?.y ?? pageSize.height / 2) - height / 2))), ...(scene.schemaVersion === 4 ? { blendMode: 'normal' as const } : {}), type: 'image', assetId: null, fit: 'cover', crop: { x: 0, y: 0, width: 1, height: 1 }, slot: { key: elementId, label: '上传图片', state: 'placeholder' } };
      s.apply([{ type: 'addElement', pageId, elementId, element }, { type: 'replaceImage', elementId, assetId, asset }], { [assetId]: bytes }); choose([elementId]);
    }
    setNotice('图片已添加，可在右侧裁剪与调色'); dismissResources();
  };
  const download = async () => {
    if (composing || editing || localEdit || migration) throw new Error('请先完成当前编辑或迁移预览，再导出');
    const connection = exportContext.current;
    const ensureConnection = () => { if (exportContext.current.session !== s || exportContext.current.host !== connection.host || exportContext.current.signal !== connection.signal || connection.signal?.aborted) throw new Error('海报连接已变化，旧导出结果已取消。'); };
    if (format === 'pdf') {
      if (pdfTaskRef.current && pdfTaskRef.current.state.phase !== 'finished') throw new Error('已有 PDF 导出任务');
      const task = createPdfEditorTask({ session: s, host: props.host, title: props.title, currentPageId: pageId,
        scope: exportPreferences.scope, range: exportPreferences.range, settings: normalizePdfSettings(exportPreferences.pdf), signal: props.exportSignal, ensureConnection });
      pdfTaskRef.current = task; setPdfTask(task); return;
    }
    await s.whenReady(); ensureConnection();
    if (s.pendingInput) throw new Error('请先完成文字编辑，再导出');
    setExporting(true);
    try {
      const current = s.scene, sourceLabel = s.dirty ? '当前草稿' : '正式版本 v' + s.baseVersionIdx;
      const scope = exportPreferences.scope === 'default' ? format === 'pdf' ? 'all' : 'current' : exportPreferences.scope;
      const pageIds = format === 'poster' ? current.pageOrder : resolvePageSelection(current, pageId, scope, exportPreferences.range);
      let file;
      try { file = format === 'poster' ? { bytes: await s.exportNative(), filename: safeDownloadName(props.title) + '.poster', contentType: 'application/octet-stream' } : await createDesignDownload(current, s.bytes, props.title, { format: format as DownloadFormat, pageIds, multiplier, ...exportPreferences }); }
      catch (reason) {
        if (!isSvgDownloadBatchesRequiredError(reason)) throw reason;
        try { ensureConnection(); } catch (error) { reason.plan.release(); throw error; }
        setSvgPlan({ plan: reason.plan, sourceLabel, pageLabels: reason.plan.batches.map(batch => batch.pageIds.map(id => String(current.pageOrder.indexOf(id) + 1))) }); return;
      }
      ensureConnection();
      await props.host.download({ ...file, bytes: Uint8Array.from(file.bytes).buffer });
      const hasPlaceholders = pageIds.some(pid => pageElementIds(current, pid).some(id => current.elements[id].slot?.state === 'placeholder'));
      setNotice('已导出 ' + pageIds.length + ' 页 · ' + sourceLabel + (hasPlaceholders ? ' · 仍包含占位内容' : ''));
    } finally { setExporting(false); }
  };
  const currentResourceDrag = (event: React.DragEvent) => {
    const drag = draggedResource.current;
    return event.isTrusted && drag?.source.isConnected && drag.scope === interactionScope && drag.scene === s.scene
      && drag.source.closest('.editor-surface') === drag.surface && event.currentTarget.closest('.editor-surface') === drag.surface ? drag : null;
  };
  const beginResourceDrag = (event: React.DragEvent) => {
    clearResourceDrag();
    if (!event.isTrusted || event.defaultPrevented || readonly || presenting || editing || composing || localEdit || migration || modalOpen) return;
    const source = event.target instanceof Element ? event.target.closest('[draggable="true"]') : null;
    if (!source || source.closest('[data-editor-panel="resources"]')?.closest('.editor-surface') !== event.currentTarget) return;
    const data = event.dataTransfer.getData('application/x-poster-resource');
    // Keep only this editor's active native drag: some WebKit runtimes lose custom MIME data in transit.
    if (data) {
      const end = () => { clearResourceDrag(); setDragOver(false); };
      source.addEventListener('dragend', end, { once: true });
      draggedResource.current = { data, source, surface: event.currentTarget, scope: interactionScope, scene: s.scene, end };
    }
  };
  const dropResource = (event: React.DragEvent) => {
    const startedHere = draggedResource.current, local = currentResourceDrag(event);
    clearResourceDrag();
    event.preventDefault(); setDragOver(false);
    if (readonly || presenting || editing || composing || localEdit || migration || modalOpen) return;
    const bounds = viewport.current?.querySelector('.page-wrap')?.getBoundingClientRect();
    const point = bounds ? { x: (event.clientX - bounds.x) / zoom, y: (event.clientY - bounds.y) / zoom } : undefined;
    const file = event.dataTransfer.files[0];
    if (file) { act(() => /\.poster$/i.test(file.name) ? importComponentFile(file, point) : upload(file, false, point)); return; }
    if (startedHere && !local) return;
    const data = event.dataTransfer.getData('application/x-poster-resource') || local?.data;
    if (!data) return;
    act(() => {
      const payload = JSON.parse(data) as { kind?: string; id?: string; componentKind?: ComponentKind };
      if (payload.kind === 'svg') { const resource = SVG_RESOURCES.find(item => item.id === payload.id); if (resource) return insertSvg(resource, point); }
      if (payload.kind === 'illustration' && payload.id) return insertIllustration(payload.id, point);
      if (payload.kind === 'food-asset' && payload.id && local) return insertFoodAsset(payload.id, point);
      if (payload.kind === 'text') { const preset = TEXT_PRESETS.find(item => item.id === payload.id); if (preset) add('text', preset, point); }
      if (payload.kind === 'component' && payload.id && payload.componentKind) insertLibrary(payload.componentKind, payload.id, point);
      if (payload.kind === 'shape' && ['rect', 'ellipse', 'line', 'triangle', 'diamond', 'star', 'arrow'].includes(payload.id ?? '')) add(payload.id as ShapeStyle['kind'], undefined, point);
      if (payload.kind === 'asset' && payload.id) insertAsset(payload.id, point);
    });
  };
  // Only presentation reads share this value; async actions read the live session.
  const dirty = s.dirty;
  const cropZoom = e?.type === 'image' && e.assetId ? centerCrop(scene.assets[e.assetId].width, scene.assets[e.assetId].height, e.width, e.height).width / e.crop.width : 1;


  return <DialogFocusProvider value={{ fallbackFocus: () => isVisibleFocusTarget(viewport.current) ? viewport.current : inspectorTrigger.current ?? resourcesTrigger.current, returnFocus: () => dialogReturnTarget.current }}><main className={`poster-editor ${props.thumbnail || props.compare ? 'preview-only' : ''} ${presenting ? 'presenting' : ''} ${panels && !readonly && !presenting ? 'panels-open' : ''} ${inspector && !readonly && !presenting ? 'inspector-open' : ''} ${compact ? 'compact-layout' : ''} ${panelPrimary ? 'panel-primary' : ''}`} data-testid="poster-editor" data-element-count={Object.keys(scene.elements).length} data-version={s.baseVersionIdx} data-dirty={dirty} data-status={s.status} data-modal-open={modalOpen} data-recovery-blocked={s.recoveryBlocked}><div className="editor-surface" inert={modalOpen} onDragStart={beginResourceDrag} onDragEnd={() => { clearResourceDrag(); setDragOver(false); }} onDrop={() => { clearResourceDrag(); setDragOver(false); }} onFocusCapture={event => { const kind = (event.target as HTMLElement).closest('[data-editor-panel]')?.getAttribute('data-editor-panel'); if (kind === 'resources' || kind === 'inspector') lastPanel.current = kind; }}>
    {!props.thumbnail && !props.compare && <><header className="toolbar"><div className="identity"><div><strong>Poster</strong><small>你的灵感，在这里成形</small></div></div><button ref={resourcesTrigger} className="panel-toggle" aria-label="切换素材面板" aria-controls="poster-resources" aria-expanded={panels} onClick={event => panels ? closePanel('resources') : openPanel('resources', event.currentTarget)}><Icon name="layers"/></button><div className="history"><button title="撤销 Ctrl+Z" aria-label="撤销" disabled={readonly || !s.canUndo} onClick={() => act(() => s.undo())}><Icon name="undo"/></button><button title="重做 Ctrl+Shift+Z" aria-label="重做" disabled={readonly || !s.canRedo} onClick={() => act(() => s.redo())}><Icon name="redo"/></button></div><div id="poster-save-state" className="save-state" role="status" aria-live="polite" aria-atomic="true"><i className={dirty ? 'unsaved' : ''}/>{s.status}{(composing || editing || localEdit) && <span> · 请先完成当前文字或路径编辑</span>}{loadingTemplate && <span> · 正在载入模板</span>}</div><button ref={designCheckTrigger} className="design-check-button" aria-label="设计检查" aria-haspopup="dialog" disabled={editing || composing || !!localEdit || !!migration || exporting || exportSettings || shortcuts || discardConfirm || s.loading || !!loadingTemplate} onClick={() => setDesignChecks(true)}><Icon name="check"/><span>检查</span></button><button className="present-button" onClick={() => { choose([]); setPresenting(true); }}>▷ 演示</button><button className="button secondary save" data-testid="save-version" aria-describedby="poster-save-state" disabled={readonly || s.saving || exporting || composing || editing || !!localEdit || !!migration} onClick={() => act(() => s.save())}>保存版本</button><select aria-label="导出格式" className="format" value={format} onChange={event => setFormat(event.target.value)}><option value="png">PNG</option><option value="jpeg">JPEG</option><option value="svg">SVG</option><option value="pdf">PDF</option><option value="poster">.poster</option></select>{['png', 'jpeg'].includes(format) && <select aria-label="导出倍率" className="format scale" value={multiplier} onChange={event => setMultiplier(Number(event.target.value))}><option value={1}>1×</option><option value={2}>2×</option></select>}<button className="export-settings-button" aria-label="导出设置" title="页面、透明背景与质量" onClick={() => setExportSettings(true)}>⚙</button><button className="button primary" data-testid="export" disabled={exporting || !!pdfTask} onClick={() => act(download)}><Icon name="download"/>{exporting ? '导出中…' : '导出'}</button></header>
    <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">第 {scene.pageOrder.indexOf(pageId) + 1} 页，{selected.length ? `已选择 ${selected.length} 个元素：${selected.map(id => scene.elements[id]?.name).filter(Boolean).join('、')}` : '未选择元素'}</p><div className="agent-handoff-bar" data-testid="agent-context"><div><strong>第 {scene.pageOrder.indexOf(pageId) + 1} 页 · {page.name}</strong><span>{s.recoveryBlocked ? '合并恢复尚未完成，Agent 已暂停' : s.preparing ? '正在保存画布，准备交给 Agent…' : dirty ? `当前草稿 ${scene.pageOrder.length} 页 · Agent 尚未读取这些修改，正式 v${s.baseVersionIdx} 有 ${s.savedPageCount} 页` : `Agent 可读取正式 v${s.baseVersionIdx} · 共 ${s.savedPageCount} 页`}</span></div><button className="plain-button" data-testid="comment-page" disabled={readonly || editing || composing || !page.childIds.length} title="保存当前画布，并为当前页面添加修改建议" onClick={() => act(() => props.onComment([], pageId))}>{dirty ? '保存并批注本页' : '批注当前页'}</button></div>
    {(s.error || notice || s.conflict) && <div className={`notice ${s.error || s.conflict ? 'error' : ''}`} role={s.error || s.conflict ? 'alert' : 'status'}>{s.error || notice}{s.conflict && (s.recoveryAvailable ? ' · 版本冲突：请在合并审查中保留并核对双方修改。' : ' · 版本冲突：草稿已保留。请导出 .poster 备份后，打开最新版本重新应用修改。')}{s.conflict && <button className="plain-button" disabled={s.recoveryBlocked} onClick={() => { setDiscardError(''); setDiscardConfirm(true); }}>已备份，丢弃本地草稿</button>}<button aria-label="关闭提示" onClick={() => setNotice('')}>×</button></div>}</>}
    {!props.thumbnail && !props.compare && !presenting && <CapacityPanel session={s} host={props.host} title={props.title} pageId={pageId} blocked={editing || composing || exporting || s.saving || s.preparing} onPrepared={reviewImport} onImported={() => { choose([]); setActivePage(''); }}/>}
    {(s.recoveryBlocked || s.recoveryController || (s.conflict && s.recoveryAvailable)) && <React.Suspense fallback={<div role="status">正在载入合并审查…</div>}><MergePanel session={s} host={props.host}/></React.Suspense>}
    <div className="workbench">{compact && shortViewport && hasToolPanel && <button className="return-canvas" onClick={() => { if (inspectorInputPending) return; setPanels(false); setInspector(false); queueMicrotask(() => viewport.current?.focus()); }}>返回画布</button>}
      {!readonly && !presenting && <><nav className="rail" aria-label="设计工具" onKeyDown={event => navigateRovingButtons(event, 'horizontal')}>{TOOL_TABS.map(([value, icon, label]) => <button key={value} data-roving tabIndex={railFocus === value ? 0 : -1} onFocus={() => setRailFocus(value)} aria-controls="poster-resources" aria-expanded={tab === value && panels} className={tab === value && panels ? 'active' : ''} onClick={event => { openPanel('resources', event.currentTarget, value); setDrawMode(value === 'draw'); }}><Icon name={icon}/><span>{label}</span></button>)}<button ref={inspectorTrigger} data-roving tabIndex={railFocus === 'properties' ? 0 : -1} onFocus={() => setRailFocus('properties')} aria-label="属性面板" aria-controls="poster-inspector" aria-expanded={inspector} onClick={event => inspector ? closePanel('inspector') : openPanel('inspector', event.currentTarget)}><span aria-hidden="true">☷</span><span>属性</span></button><button className="rail-help" data-roving tabIndex={railFocus === 'shortcuts' ? 0 : -1} onFocus={() => setRailFocus('shortcuts')} aria-label="键盘快捷键" onClick={() => setShortcuts(true)}>?</button></nav>
      {panels && <ResourcePanel schemaVersion={scene.schemaVersion} templateSession={s} targetPageId={pageId} onComponent={insertLibrary} onImportComponent={() => componentInput.current?.click()} loadingTemplate={loadingTemplate} loadingIllustration={loadingIllustration ?? (loadingFoodAsset ? "food-pending" : null)} foodAssetPanel={catalogQuery => <FoodAssetPanel globalQuery={catalogQuery} pack={foodPack} loading={loadingFoodCatalog} error={foodCatalogError} loadingId={loadingFoodAsset} blocked={!!loadingTemplate || !!loadingIllustration || s.pendingInput} onRetry={() => setFoodCatalogAttempt(value => value + 1)} onInsert={id => act(() => insertFoodAsset(id))}/>} tab={tab} elementCount={pageElementIds(scene, pageId).length} layers={<LayerList scene={scene} ids={page.childIds} selected={selected} onSelect={choose}/>} uploadGallery={<><label className="checkbox"><input aria-label="上传前调整尺寸和压缩" type="checkbox" checked={uploadOptions} onChange={event => setUploadOptions(event.target.checked)}/>上传前调整尺寸和压缩</label>{scene.schemaVersion === 4 && <><button className="plain-button full" onClick={() => vectorInput.current?.click()}>导入可编辑 SVG 路径…</button><FontUploadPanel session={s} blocked={!!localEdit || editing || composing} onError={setNotice}/></>}<AssetGallery scene={scene} bytes={s.bytes} onInsert={insertAsset}/></>} extraPanel={tab === 'bulk' ? <BulkCreatePanel scene={scene} pageId={pageId} bytes={s.bytes} onCreate={result => { if (editing || composing) throw new Error("请先完成文字输入，再批量创建"); s.replace(result.scene); changePage(result.pageIds[0]); setNotice('已批量创建 ' + result.pageIds.length + ' 页，可撤销'); dismissResources(); }}/> : tab === 'widgets' ? <WidgetsPanel scene={scene} pageId={pageId} onInsert={result => { s.replace(result.scene); choose(result.ids); dismissResources(); }}/> : tab === 'draw' ? <div className="drawing-tools"><p className="panel-tip">在画布上拖动绘制线条，笔画仍可选择、缩放和修改颜色。</p><button className={drawMode ? 'button primary full' : 'button secondary full'} onClick={() => { setDrawMode(value => !value); choose([]); dismissResources(); }}>{drawMode ? '结束绘图 / 选择元素' : '开始绘图'}</button><label>画笔颜色<input aria-label="画笔颜色" type="color" value={brushColor} onChange={event => setBrushColor(event.target.value)}/></label><label>画笔粗细 · {brushWidth} px<input aria-label="画笔粗细" type="range" min="1" max="80" value={brushWidth} onChange={event => setBrushWidth(Number(event.target.value))}/></label><p className="panel-tip">按 Esc 返回选择工具。</p></div> : undefined} onClose={() => closePanel('resources')} onKeyDown={event => panelEscape(event, 'resources')} onTemplate={applyTemplate} onShape={add} onText={preset => add('text', preset)} onSvg={resource => act(() => insertSvg(resource))} onIllustration={id => act(() => insertIllustration(id))} onPalette={applyPalette} onColor={color => e && (e.type === 'text' || e.type === 'shape') ? style({ fill: color }) : op({ type: 'setBackground', pageId, background: color })} onUpload={() => { setReplacement(false); imageInput.current?.click(); }} onImport={() => nativeInput.current?.click()}/>}</>}
      <section className="canvas-area" hidden={panelPrimary}>
        {!readonly && !presenting && <div className="context-toolbar"><span className="context-label">{selected.length ? (selected.length > 1 ? selected.length + ' 个元素' : e?.name) : '设计画布'}</span>{e && <><button title="复制所选 Ctrl+D" aria-label="复制所选" disabled={locked} onClick={duplicate}>⧉</button><button aria-label="水平翻转" title="水平翻转" disabled={locked} onClick={() => flip('x')}>↔</button><button aria-label="垂直翻转" title="垂直翻转" disabled={locked} onClick={() => flip('y')}>↕</button><button aria-label="复制样式" title="复制样式" onClick={() => { setStyleClipboard(captureStyle(e)); setNotice("样式已复制，选择相同类型元素后粘贴"); }}>◩</button><button aria-label="粘贴样式" title="粘贴样式" disabled={locked || !styleClipboard} onClick={() => act(() => op(...pasteStyle(scene, selected, styleClipboard!)))}>▨</button><span className="toolbar-divider"/><select aria-label="元素对齐" value="" disabled={locked} onChange={event => align(event.target.value as Alignment)}><option value="" disabled>位置 / 对齐</option><option value="left">左对齐</option><option value="center">水平居中</option><option value="right">右对齐</option><option value="top">顶部对齐</option><option value="middle">垂直居中</option><option value="bottom">底部对齐</option><option value="horizontal">水平等距分布</option><option value="vertical">垂直等距分布</option></select>{e.type === 'text' && !('defaultStyle' in e) && <><button aria-label="粗体" aria-pressed={scene.fonts[e.fontId]?.weight === 700} disabled={locked} onClick={() => style({ fontId: fontWeightVariant(e.fontId, scene.fonts[e.fontId]?.weight !== 700) })}><b>B</b></button><button aria-label="斜体" aria-pressed={!!e.italic} disabled={locked} onClick={() => style({ italic: !e.italic })}><i>I</i></button><button aria-label="下划线" aria-pressed={!!e.underline} disabled={locked} onClick={() => style({ underline: !e.underline })}><u>U</u></button></>}</>}<div className="context-end"><button className="inspector-toggle" aria-controls="poster-inspector" aria-expanded={inspector} onClick={event => inspector ? closePanel('inspector') : openPanel('inspector', event.currentTarget)}>属性</button><button aria-label="显示网格" aria-pressed={grid} onClick={() => setGrid(value => !value)}>网格</button><button aria-label="自动吸附" aria-pressed={snap} onClick={() => setSnap(value => !value)}>吸附</button></div></div>}
        {!readonly && !presenting && <div className="workspace-links"><button onClick={event => openPanel('resources', event.currentTarget, 'layers')}>进入图层</button><button onClick={event => openPanel('inspector', event.currentTarget)}>进入属性</button><button onClick={() => document.querySelector<HTMLElement>('.page-tab[tabindex="0"]')?.focus()}>进入页面</button><span id="poster-workspace-help" className="sr-only">工作区内可用方向键移动所选元素。Tab 离开工作区，进入图层可用上下键浏览、回车选择。</span></div>}<div className="canvas-meta"><span>{page.name}<span className="document-caption"> / {props.title}</span></span><small>{pageSize.width} × {pageSize.height} px{readonly ? ' · 只读' : ''}</small></div><div className={`canvas-viewport ${dragOver ? "drop-active" : ""} ${navigation.navigating ? "navigation-ready" : ""} ${navigation.panning ? "is-panning" : ""}`} ref={viewport} tabIndex={0} role="region" data-editor-workspace aria-label="设计画布工作区" aria-describedby="poster-workspace-help" data-camera-x={camera.x} data-camera-y={camera.y} data-camera-zoom={zoom} {...navigation.events} onDragOver={event => { if (!readonly && !presenting && !editing && !composing && !localEdit && !migration && !modalOpen && (event.dataTransfer.types.includes("Files") || event.dataTransfer.types.includes("application/x-poster-resource") || currentResourceDrag(event))) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDragOver(true); } }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false); }} onDrop={dropResource}><div className="page-wrap" style={{ left: camera.x, top: camera.y, width: pageSize.width * zoom, height: pageSize.height * zoom }}>{s.loading ? <div className="canvas-loading">正在加载图片素材…</div> : <PosterCanvas interaction={canvasInteraction} scene={scene} bytes={s.bytes} camera={camera} viewportSize={viewportSize} hitTest={canvasHitTest} selected={selected} markerIds={props.markerIds ?? EMPTY_IDS} readonly={!!readonly || presenting || !!loadingTemplate || modalOpen} onSelect={choose} onText={beginText} onImage={elementId => { choose([elementId]); setReplacement(true); imageInput.current?.click(); }} onOperations={operations => op(...operations)} onError={setNotice} onRetryResources={() => setResourceRetry(value => value + 1)} onResourceState={next => setCanvasResources(old => old && old.pageId === next.pageId && old.key === next.key && old.status === next.status && old.version === next.version ? old : next)} pageId={pageId} snap={snap} grid={grid} drawing={drawMode && !readonly && !presenting ? { color: brushColor, width: brushWidth } : null} onDraw={points => { const xs = points.filter((_, i) => i % 2 === 0), ys = points.filter((_, i) => i % 2 === 1); const x = Math.min(...xs), y = Math.min(...ys), elementId = newPosterId('path'); const element: PosterElement = { ...elementBase('自由笔画', Math.max(1, Math.max(...xs) - x), Math.max(1, Math.max(...ys) - y), x, y), type: 'path', points: points.map((point, index) => point - (index % 2 === 0 ? x : y)), stroke: brushColor, strokeWidth: brushWidth, fill: 'transparent', closed: false }; if (op({ type: 'addElement', pageId, elementId, element })) choose([elementId]); }}/>}
{editing && canvasEditing && e?.type === 'text' && !('defaultStyle' in e) && <textarea autoFocus className="canvas-text-input" data-testid="canvas-text-editor" aria-label="画布文字编辑" value={text} style={{ width: e.width, height: e.height, fontSize: e.fontSize, lineHeight: e.lineHeight, letterSpacing: e.letterSpacing, fontWeight: scene.fonts[e.fontId]?.weight, fontFamily: fontFamilyFor(e.fontId), fontStyle: e.italic ? 'italic' : 'normal', color: e.fill, textAlign: e.align, transform: `matrix(${worldTransform(scene, id).map(value => value * zoom).join(',')})` }} onChange={event => setText(event.target.value)} onCompositionStart={() => setComposing(true)} onCompositionEnd={event => { setComposing(false); setText(event.currentTarget.value); }} onBlur={commitText} onKeyDown={event => { if (!composing && (event.ctrlKey || event.metaKey) && event.key === 'Enter') commitText(); }}/>}</div></div><footer className="canvas-footer"><span><i/>{selected.length ? `${selected.length} 个元素已选择` : `${scene.pageOrder.length} 页设计`} {overflow.length > 0 && <b>· {overflow.length} 处文字溢出</b>}</span><div><button className="hand-tool" aria-label="平移画布" aria-pressed={navigation.hand} title="平移画布 H · 按住空格拖动" onClick={() => navigation.setHand(value => !value)}><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 13V5a2 2 0 0 1 4 0v7-9a2 2 0 0 1 4 0v9-6a2 2 0 0 1 4 0v7-3a2 2 0 0 1 4 0v7c0 5-3 8-8 8h-1c-3 0-5-2-7-4l-4-5a2 2 0 0 1 3-3l3 3" transform="translate(-1 -1) scale(.95)"/></svg></button><span className="navigation-tip">空格拖动 · Ctrl 滚轮缩放</span><button aria-label="缩小" onClick={() => setZoom(value => Math.max(.05, value - .1))}>−</button><input aria-label="画布缩放" type="range" min="5" max="400" value={Math.round(zoom * 100)} onChange={event => setZoom(Number(event.target.value) / 100)}/><span className="zoom-value">{Math.round(zoom * 100)}%</span><button aria-label="放大" onClick={() => setZoom(value => value + .1)}>＋</button><button onClick={fit}>适合页面</button></div></footer>
        {!props.thumbnail && !props.compare && <div className="page-strip" role="navigation" aria-label="页面"><div className="page-tabs" onKeyDown={event => navigateRovingButtons(event, 'horizontal')} onDragOver={event => { if (draggedPage.current && !readonly && !presenting && !editing && !composing) event.preventDefault(); }} onDrop={event => { if (!draggedPage.current || readonly || presenting || editing || composing) return; event.preventDefault(); const source = draggedPage.current; draggedPage.current = null; op({ type: "reorderPages", pageIds: [...scene.pageOrder.filter(pid => pid !== source), source] }); }}>{scene.pageOrder.map((pid, index) => { const size = effectivePageSize(scene, pid); return <button className={pid === pageId ? 'page-tab active' : 'page-tab'} key={pid} data-roving tabIndex={pid === (scene.pageOrder.includes(pageFocus) ? pageFocus : pageId) ? 0 : -1} onFocus={() => setPageFocus(pid)} data-testid={'page-' + pid} aria-label={'第 ' + (index + 1) + ' 页 ' + scene.pages[pid].name} aria-pressed={pid === pageId} draggable={!readonly && !presenting && !editing && !composing} onDragStart={event => { draggedPage.current = pid; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-poster-page', pid); }} onDragEnd={() => { draggedPage.current = null; }} onDragOver={event => { if (draggedPage.current && !readonly && !editing && !composing) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }} onDrop={event => { event.preventDefault(); if (draggedPage.current && !readonly && !editing && !composing) { act(() => op(movePageBefore(scene, draggedPage.current!, pid))); draggedPage.current = null; } }} onClick={() => changePage(pid)}><span className="page-number">{index + 1}</span><span className="page-thumbnail"><PagePreview scene={scene} pageId={pid} bytes={s.bytes} retryKey={resourceRetry} width={Math.min(38, 38 * size.width / size.height)}/></span><span>{scene.pages[pid].name}</span><small>{size.width} × {size.height} · {scene.pages[pid].childIds.length} 个图层</small></button>; })}{!readonly && !presenting && <span className="page-drop-end" title="拖动页面到这里放到最后">拖到末尾</span>}</div>{!readonly && !presenting && <button className="add-page" onClick={addPage} disabled={scene.pageOrder.length >= 20}>＋ 添加页面</button>}</div>}
      </section>
      {!readonly && !presenting && inspector && <aside className="properties" id="poster-inspector" data-editor-panel="inspector" aria-labelledby="poster-inspector-heading" onKeyDown={event => panelEscape(event, 'inspector')}><div className="property-title"><h2 id="poster-inspector-heading" tabIndex={-1}>{e ? e.type === 'text' ? '文字' : e.type === 'image' ? '图片' : e.type === 'group' ? '组合' : e.type === 'path' ? '绘图' : '形状' : '页面设置'}</h2><span>{e ? '元素属性' : '画布'}</span><button aria-label="收起属性面板" onClick={() => closePanel('inspector')}>×</button></div><button className="plain-button full" onClick={() => { choose([]); document.getElementById('poster-inspector-heading')?.focus(); }}>清除选择 / 页面设置</button>
        {e ? <><label>图层名称<input aria-label="图层名称" value={e.name} disabled={locked} onChange={event => style({ name: event.target.value })}/></label><div className="two-col"><label>宽度<input aria-label="元素宽度" type="number" min="1" value={Math.round(e.width)} disabled={locked} onChange={event => style({ width: Number(event.target.value) })}/></label><label>高度<input aria-label="元素高度" type="number" min="1" value={Math.round(e.height)} disabled={locked} onChange={event => style({ height: Number(event.target.value) })}/></label></div><div className="two-col"><label>X<input aria-label="X" type="number" value={Math.round(e.transform[4])} disabled={locked} onChange={event => { const transform: Transform = [...e.transform]; transform[4] = Number(event.target.value); op({ type: 'setTransform', elementId: id, transform }); }}/></label><label>Y<input aria-label="Y" type="number" value={Math.round(e.transform[5])} disabled={locked} onChange={event => { const transform: Transform = [...e.transform]; transform[5] = Number(event.target.value); op({ type: 'setTransform', elementId: id, transform }); }}/></label></div>
        {e.type === 'group' && <section className="component-inspector" aria-label="组合编辑"><h3>组合配色</h3><div className="component-colors">{componentColors(scene, [id]).map(color => <label key={color} title={color}><input type="color" aria-label={`组件颜色 ${color}`} value={color} disabled={locked} onChange={event => act(() => s.replace(recolorComponent(s.scene, [id], color, event.target.value)))}/><span>{color}</span></label>)}</div><h3>文字与部件</h3><div className="component-parts">{componentElementIds(scene, [id]).filter(child => child !== id && scene.elements[child].type !== 'group').map(child => <button key={child} data-testid={`component-part-${child}`} onClick={() => choose([child])}><span>{scene.elements[child].type === 'text' ? 'T' : '◇'}</span>{scene.elements[child].name}</button>)}</div><p className="panel-tip">拖动组合可整体移动。点击上方部件分别编辑，或双击画布中的文字。</p></section>}
        {parentIdOf(scene, id) && scene.elements[parentIdOf(scene, id)!]?.type === 'group' && <button className="plain-button full" onClick={() => choose([parentIdOf(scene, id)!])}>返回上级组合</button>}
        <button className="plain-button full" disabled={exporting || editing || composing} onClick={() => act(exportComponent)}>导出所选组件</button>
        {e.type === 'text' && <p className="panel-tip">拖动角点等比调整文字大小；拖动边点调整文本框。上方圆柄可旋转。</p>}
        <fieldset disabled={locked}><legend>样式</legend><label>旋转角度<input aria-label="旋转角度" type="number" step="1" min="-360" max="360" value={Math.round(Math.atan2(e.transform[1], e.transform[0]) * 180 / Math.PI)} onChange={event => { const radians = Number(event.target.value) * Math.PI / 180 - Math.atan2(e.transform[1], e.transform[0]), c = Math.cos(radians), n = Math.sin(radians), t = e.transform; op({ type: 'setTransform', elementId: id, transform: [c * t[0] - n * t[1], n * t[0] + c * t[1], c * t[2] - n * t[3], n * t[2] + c * t[3], t[4], t[5]] }); }}/></label>
        {e.type === 'text' && !('defaultStyle' in e) && <><label>文字内容<textarea aria-label="文字内容" value={editing ? text : e.text} rows={4} onFocus={() => { if (!editing) setText(e.text); setCanvasEditing(false); setEditing(true); }} onChange={event => setText(event.target.value)} onCompositionStart={() => setComposing(true)} onCompositionEnd={event => { setComposing(false); setText(event.currentTarget.value); }} onBlur={commitText}/></label>{editing && <button className="button secondary full" disabled={composing} onClick={commitText}>完成编辑</button>}<label>字体<select aria-label="字体" value={scene.fonts[e.fontId]?.family} onChange={event => { const fontId = Object.keys(BUILTIN_FONTS).find(key => BUILTIN_FONTS[key].family === event.target.value && BUILTIN_FONTS[key].weight === (scene.fonts[e.fontId]?.weight ?? 400)); if (fontId) style({ fontId }); }}><option value="Noto Sans SC">思源黑体 · 中文 / 英文</option><option value="Bodoni Moda">Bodoni Moda · 杂志衬线</option><option value="DM Sans">DM Sans · 简洁无衬线</option><option value="Noto Serif SC">思源宋体 · 中文衬线</option></select></label><div className="two-col"><label>字号<input aria-label="字号" type="number" min="4" max="400" value={e.fontSize} onChange={event => style({ fontSize: Number(event.target.value) })}/></label><label>字重<select aria-label="字重" value={e.fontId} onChange={event => style({ fontId: event.target.value })}><option value={fontWeightVariant(e.fontId, false)}>常规</option><option value={fontWeightVariant(e.fontId, true)}>粗体</option></select></label></div><label>文字颜色<input aria-label="文字颜色" type="color" value={e.fill === "transparent" ? "#252234" : e.fill.slice(0, 7)} onChange={event => style({ fill: event.target.value })}/></label><div className="two-col"><label>行距<input aria-label="行距" type="number" step=".1" min=".8" max="3" value={e.lineHeight} onChange={event => style({ lineHeight: Number(event.target.value) })}/></label><label>字距<input aria-label="字距" type="number" value={e.letterSpacing} onChange={event => style({ letterSpacing: Number(event.target.value) })}/></label></div><label>对齐<select aria-label="文字对齐" value={e.align} onChange={event => style({ align: event.target.value })}><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option></select></label><TextEffects element={e} onStyle={style}/>{overflow.includes(id) && <p className="field-warning">文字超出了文本框。请扩大文本框或缩小字号。</p>}</>}
        {e.type === 'text' && 'defaultStyle' in e && <><button className="button secondary full" onClick={() => beginLocalEdit(id)}>编辑富文本与弧文…</button><TextEffects element={e} onStyle={style}/><p className="panel-tip">{e.runs.length} 个样式分段 · {e.flow.kind === 'arc' ? '圆弧文字' : '文本框'}</p><FontUploadPanel session={s} selectedId={id} blocked={!!localEdit || editing || composing} onError={setNotice}/></>}
        {e.type === 'path' && 'geometry' in e && <><button className="button secondary full" onClick={() => beginLocalEdit(id)}>编辑路径节点…</button><PaintControls label="路径填充" value={e.fill} onApply={fill => style({ fill })}/><PaintControls label="路径描边" value={e.stroke} onApply={stroke => style({ stroke })}/><label>描边宽度<input type="number" min="0" max="512" value={e.strokeWidth} onChange={event => style({ strokeWidth: Number(event.target.value) })}/></label></>}
        {'blendMode' in e && e.type !== 'group' && <label>混合模式<select aria-label="混合模式" value={e.blendMode} onChange={event => style({ blendMode: event.target.value })}>{[['normal','正常'],['multiply','正片叠底'],['screen','滤色'],['overlay','叠加'],['darken','变暗'],['lighten','变亮']].map(([value,label]) => <option value={value} key={value}>{label}</option>)}</select></label>}
        {e.type === 'shape' && 'blendMode' in e && <><PaintControls label="形状填充" value={e.fill} onApply={fill => style({ fill })}/><PaintControls label="形状描边" value={e.stroke} onApply={stroke => style({ stroke })}/></>}
        {e.type === 'shape' && <><label>填充颜色<input aria-label="填充颜色" type="color" value={e.fill === 'transparent' ? '#ffffff' : typeof e.fill === 'string' ? e.fill : e.fill.stops[0].color.slice(0,7)} onChange={event => style({ fill: event.target.value })}/></label><label>描边颜色<input aria-label="描边颜色" type="color" value={e.stroke === 'transparent' ? '#333333' : typeof e.stroke === 'string' ? e.stroke : e.stroke.stops[0].color.slice(0,7)} onChange={event => style({ stroke: event.target.value })}/></label><div className="two-col"><label>描边宽度<input type="number" min="0" max="40" value={e.strokeWidth} onChange={event => style({ strokeWidth: Number(event.target.value) })}/></label><label>圆角<input type="number" min="0" value={e.cornerRadius} onChange={event => style({ cornerRadius: Number(event.target.value) })}/></label></div></>}
        {e.type === 'path' && !('geometry' in e) && <><label>笔画颜色<input aria-label="笔画颜色" type="color" value={e.stroke === 'transparent' ? '#8b3dff' : e.stroke.slice(0, 7)} onChange={event => style({ stroke: event.target.value })}/></label><label>笔画粗细<input aria-label="笔画粗细" type="range" min="1" max="80" value={e.strokeWidth} onChange={event => style({ strokeWidth: Number(event.target.value) })}/></label><label className="checkbox"><input type="checkbox" aria-label="封闭路径" checked={e.closed} onChange={event => style({ closed: event.target.checked })}/>封闭路径</label>{e.closed && <label>路径填充<input aria-label="路径填充" type="color" value={e.fill === 'transparent' ? '#ffffff' : e.fill.slice(0, 7)} onChange={event => style({ fill: event.target.value })}/></label>}</>}
        {e.type === 'image' && <><label>图片形状<select aria-label="图片形状" value={e.mask ?? 'rect'} onChange={event => style({ mask: event.target.value })}><option value="rect">矩形</option><option value="ellipse">圆形 / 椭圆</option><option value="rounded">圆角</option><option value="diamond">菱形</option><option value="triangle">三角形</option><option value="star">星形</option></select></label><button className="button secondary full" data-testid="replace-image" onClick={() => { setReplacement(true); imageInput.current?.click(); }}><Icon name="image"/>替换图片</button>{e.assetId && <><label>适配方式<select aria-label="图片适配" value={e.fit} onChange={event => op({ type: 'replaceImage', elementId: id, assetId: e.assetId!, asset: scene.assets[e.assetId!], fit: event.target.value as 'cover' | 'contain' })}><option value="cover">填充并裁剪</option><option value="contain">完整适配</option></select></label>{e.fit === 'cover' && <><label>裁剪缩放 <span>{cropZoom.toFixed(1)}×</span><input aria-label="裁剪缩放" type="range" min="1" max="4" step=".1" value={cropZoom} onChange={event => { const crop = centerCrop(scene.assets[e.assetId!].width, scene.assets[e.assetId!].height, e.width, e.height); const value = Number(event.target.value); crop.width /= value; crop.height /= value; crop.x = Math.max(0, Math.min(1 - crop.width, e.crop.x + (e.crop.width - crop.width) / 2)); crop.y = Math.max(0, Math.min(1 - crop.height, e.crop.y + (e.crop.height - crop.height) / 2)); op({ type: 'setCrop', elementId: id, crop }); }}/></label>{(['x', 'y'] as const).map(axis => <label key={axis}>{axis === 'x' ? '水平裁剪位置' : '垂直裁剪位置'}<input aria-label={axis === 'x' ? '水平裁剪位置' : '垂直裁剪位置'} type="range" min="0" max={1 - (axis === 'x' ? e.crop.width : e.crop.height)} step=".001" value={e.crop[axis]} onChange={event => op({ type: 'setCrop', elementId: id, crop: { ...e.crop, [axis]: Number(event.target.value) } })}/></label>)}</>}</>}{e.assetId && <><div className="section-label">调整图片</div>{([['brightness', '亮度', -1, 1, .05], ['contrast', '对比度', -100, 100, 5], ['saturation', '饱和度', -1, 1, .05]] as const).map(([key, label, min, max, step]) => <label key={key}>{label}<input aria-label={label} type="range" min={min} max={max} step={step} value={e.adjustments?.[key] ?? 0} onChange={event => style({ adjustments: { brightness: 0, contrast: 0, saturation: 0, grayscale: false, ...e.adjustments, [key]: Number(event.target.value) } })}/></label>)}<label className="checkbox"><input type="checkbox" aria-label="黑白滤镜" checked={e.adjustments?.grayscale ?? false} onChange={event => style({ adjustments: { brightness: 0, contrast: 0, saturation: 0, ...e.adjustments, grayscale: event.target.checked } })}/>黑白滤镜</label><button className="plain-button full" onClick={() => style({ adjustments: { brightness: 0, contrast: 0, saturation: 0, grayscale: false } })}>重置图片调色</button></>}<p className="panel-tip">裁剪与调色保留原始图片，可随时调整。</p></>}
        {e.type !== 'group' && <><label className="checkbox"><input type="checkbox" aria-label="阴影效果" checked={!!e.shadow} onChange={event => style({ shadow: event.target.checked ? { color: '#00000066', blur: 12, offsetX: 5, offsetY: 5 } : null })}/>阴影效果</label>{e.shadow && <><label>阴影颜色<input aria-label="阴影颜色" type="color" value={e.shadow.color.slice(0, 7)} onChange={event => style({ shadow: { ...e.shadow, color: event.target.value } })}/></label><label>阴影模糊<input aria-label="阴影模糊" type="range" min="0" max="100" value={e.shadow.blur} onChange={event => style({ shadow: { ...e.shadow, blur: Number(event.target.value) } })}/></label><div className="two-col"><label>水平偏移<input type="number" aria-label="阴影水平偏移" value={e.shadow.offsetX} onChange={event => style({ shadow: { ...e.shadow, offsetX: Number(event.target.value) } })}/></label><label>垂直偏移<input type="number" aria-label="阴影垂直偏移" value={e.shadow.offsetY} onChange={event => style({ shadow: { ...e.shadow, offsetY: Number(event.target.value) } })}/></label></div></>}</>}
        <label>不透明度 <span>{Math.round(e.opacity * 100)}%</span><input aria-label="不透明度" type="range" min="0" max="1" step=".01" value={e.opacity} onChange={event => style({ opacity: Number(event.target.value) })}/></label><label className="checkbox"><input type="checkbox" checked={!e.hidden} onChange={event => style({ hidden: !event.target.checked })}/>显示元素</label><div className="two-col"><button className="plain-button" onClick={() => reorder(1)}>上移一层</button><button className="plain-button" onClick={() => reorder(-1)}>下移一层</button><button className="plain-button" onClick={() => reorder(posterLimitsForVersion(scene.schemaVersion).elements)}>置于顶层</button><button className="plain-button" onClick={() => reorder(-posterLimitsForVersion(scene.schemaVersion).elements)}>置于底层</button></div></fieldset>
        <div className="property-actions"><button className="plain-button" onClick={() => op({ type: 'setLocked', elementId: id, locked: !e.locked })}>{e.locked ? '解锁元素' : '锁定元素'}</button><button className="plain-button" disabled={locked} onClick={duplicate}>复制元素</button>{selected.length > 1 && <button className="plain-button" onClick={() => { const groupId = newPosterId('group'); if (op({ type: 'groupElements', elementIds: selected, groupId })) choose([groupId]); }}>组合所选</button>}{e.type === 'group' && <button className="plain-button" onClick={() => { if (op({ type: 'ungroupElements', elementId: id })) choose([]); }}>解组</button>}<button className="plain-button" disabled={readonly || editing || composing} title={dirty ? '保存画布并对所选元素评论' : '对所选元素评论'} onClick={() => act(() => props.onComment(selected))}>添加元素评论</button><button className="plain-button danger" disabled={locked} onClick={() => { if (op({ type: 'deleteElements', elementIds: selected })) choose([]); }}>删除元素</button></div></> : <><p className="property-description">选择元素编辑，或管理当前页面。</p><label>页面名称<input aria-label="页面名称" value={page.name} onChange={event => op({ type: 'renamePage', pageId, name: event.target.value })}/></label><div className="two-col"><button className="plain-button" onClick={duplicatePage} disabled={scene.pageOrder.length >= 20}>复制页面</button><button className="plain-button danger" disabled={scene.pageOrder.length === 1} onClick={() => { const index = scene.pageOrder.indexOf(pageId); if (op({ type: 'deletePage', pageId })) changePage(s.scene.pageOrder[Math.max(0, index - 1)]); }}>删除页面</button><button className="plain-button" disabled={scene.pageOrder.indexOf(pageId) === 0} onClick={() => { const pageIds = [...scene.pageOrder], index = pageIds.indexOf(pageId); [pageIds[index - 1], pageIds[index]] = [pageIds[index], pageIds[index - 1]]; op({ type: 'reorderPages', pageIds }); }}>页面前移</button><button className="plain-button" disabled={scene.pageOrder.indexOf(pageId) === scene.pageOrder.length - 1} onClick={() => { const pageIds = [...scene.pageOrder], index = pageIds.indexOf(pageId); [pageIds[index + 1], pageIds[index]] = [pageIds[index], pageIds[index + 1]]; op({ type: 'reorderPages', pageIds }); }}>页面后移</button></div>{scene.schemaVersion >= 3 ? <div className="page-size-controls"><p>当前页：{pageSize.width} × {pageSize.height} px</p><button className="button secondary full" aria-label="调整页面尺寸" disabled={editing || composing || s.saving || !!loadingTemplate} onClick={() => setResizeOpen(true)}>调整页面尺寸…</button><p className="panel-tip">新页面默认尺寸仅影响之后添加的空白页。</p><div className="two-col"><label>默认宽度<input aria-label="新页面默认宽度" type="number" min="64" max="4096" value={scene.pageSize.width} onChange={event => op({ type: 'setDefaultPageSize', width: Number(event.target.value), height: scene.pageSize.height })}/></label><label>默认高度<input aria-label="新页面默认高度" type="number" min="64" max="4096" value={scene.pageSize.height} onChange={event => op({ type: 'setDefaultPageSize', width: scene.pageSize.width, height: Number(event.target.value) })}/></label></div></div> : <><label className="checkbox"><input aria-label="调整尺寸时等比适配内容" type="checkbox" checked={fitContent} onChange={event => setFitContent(event.target.checked)}/>调整尺寸时等比适配内容</label><label>页面尺寸<select aria-label="页面尺寸" value={`${scene.pageSize.width}x${scene.pageSize.height}`} onChange={event => { const [width, height] = event.target.value.split('x').map(Number); act(() => s.replace(resizeDesign(scene, width, height, fitContent))); }}>{!["1080x1440", "1080x1080", "1080x1920", "1920x1080", "794x1123", "1123x1587", "1587x2245"].includes(`${scene.pageSize.width}x${scene.pageSize.height}`) && <option value={`${scene.pageSize.width}x${scene.pageSize.height}`} disabled>自定义 · {scene.pageSize.width} × {scene.pageSize.height}</option>}<option value="1080x1440">竖版 · 1080 × 1440</option><option value="1080x1080">方形 · 1080 × 1080</option><option value="1080x1920">全屏 · 1080 × 1920</option><option value="1920x1080">横版 · 1920 × 1080</option><option value="794x1123">A4 · 794 × 1123</option><option value="1123x1587">A3 · 1123 × 1587</option><option value="1587x2245">A2 · 1587 × 2245</option></select></label><div className="two-col"><label>宽<input aria-label="页面宽度" type="number" min="64" max="4096" value={scene.pageSize.width} onChange={event => act(() => s.replace(resizeDesign(scene, Number(event.target.value), scene.pageSize.height, fitContent)))}/></label><label>高<input aria-label="页面高度" type="number" min="64" max="4096" value={scene.pageSize.height} onChange={event => act(() => s.replace(resizeDesign(scene, scene.pageSize.width, Number(event.target.value), fitContent)))}/></label></div></>}{scene.schemaVersion === 4 && <PaintControls label="页面背景" value={page.background} onApply={background => op({ type: 'setBackground', pageId, background })}/>}<label>背景颜色<input aria-label="背景颜色" type="color" value={page.background === 'transparent' ? '#ffffff' : typeof page.background === 'string' ? page.background : page.background.stops[0].color.slice(0,7)} onChange={event => op({ type: 'setBackground', pageId, background: event.target.value })}/></label><label className="checkbox"><input type="checkbox" checked={page.background === 'transparent'} onChange={event => op({ type: 'setBackground', pageId, background: event.target.checked ? 'transparent' : '#fffaf1' })}/>透明背景</label><div className="design-note"><span>✳</span><strong>给设计一点呼吸感</strong><p>从模板出发，替换成你的故事。留白也是设计的一部分。</p></div></>}
        <div className="preflight"><strong>导出前检查</strong><span>{placeholders.length ? `${placeholders.length} 项占位内容待确认` : '内容已填写'}</span><span>{!canvasReady ? (canvasResources?.status === "error" ? "页面资源加载失败，暂不能检查排版" : "正在准备页面字体…") : overflow.length ? `${overflow.length} 处文字溢出` : '文字未溢出'}</span><span>{!canvasReady ? "字体覆盖尚未检查" : glyphs.length ? `缺字：${glyphs.slice(0, 8).join(' ')}` : '字体覆盖完整'}</span><small>{dirty ? '导出来源：当前草稿' : `导出来源：正式版本 v${s.baseVersionIdx}`}</small></div>
      </aside>}
    </div>{presenting && <div className="presentation-controls"><button onClick={() => changePage(scene.pageOrder[Math.max(0, scene.pageOrder.indexOf(pageId) - 1)])}>←</button><span>{scene.pageOrder.indexOf(pageId) + 1} / {scene.pageOrder.length}</span><button onClick={() => changePage(scene.pageOrder[Math.min(scene.pageOrder.length - 1, scene.pageOrder.indexOf(pageId) + 1)])}>→</button><button onClick={() => setPresenting(false)}>退出演示 Esc</button></div>}<input ref={imageInput} data-testid="image-upload" type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={event => { const file = event.target.files?.[0]; if (file) act(() => upload(file)); event.target.value = ''; }}/><input ref={componentInput} data-testid="component-upload" type="file" accept=".poster" hidden onChange={event => { const file = event.target.files?.[0]; if (file) act(() => importComponentFile(file)); event.target.value = ''; }}/><input ref={nativeInput} data-testid="native-upload" type="file" accept=".poster" hidden onChange={event => { const file = event.target.files?.[0]; if (file) act(() => importNativeFile(file)); event.target.value = ''; }}/>
    <input ref={vectorInput} hidden aria-label="导入可编辑 SVG" type="file" accept=".svg,image/svg+xml" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (!file) return; act(async () => {
      if (s.scene.schemaVersion !== 4 || s.pendingInput || readonly) throw new Error('请在可编辑的 v4 文档中导入矢量路径');
      if (file.size > 512 * 1024) throw new Error('SVG 不能超过 512 KiB'); const preview = s.captureScenePreview();
      try { const elements = importEditableSvg(await file.text()), ids = elements.map(() => newPosterId('path'));
        const next = applyOperations(preview.scene, elements.map((element,index) => ({ type: 'addElement', pageId, elementId: ids[index], element })));
        s.applyScenePreview(preview.basis, next); choose(ids); setNotice('已导入可编辑路径，可调整节点和手柄');
      } catch (reason) { s.releaseScenePreview(preview.basis); throw reason; }
    }); }}/>
  </div><div className="dialog-layer">    {modalKind === 'localEdit' && localEdit && (() => { const element = localEdit.scene.elements[localEdit.id]; return element.type === 'text' ? <RichTextDialog scene={localEdit.scene} bytes={localEdit.bytes} pageId={localEdit.pageId} elementId={localEdit.id} stale={staleLocalEdit} onBackup={backupLocalEdit} onApply={commitLocalEdit} onClose={() => setLocalEdit(null)}/> : element.type === 'path' ? <PathEditorDialog element={element} stale={staleLocalEdit} onBackup={geometry => backupLocalEdit({ ...element, geometry })} onApply={geometry => commitLocalEdit({ ...element, geometry })} onClose={() => setLocalEdit(null)}/> : null; })()}
    {modalKind === 'migration' && migration && <MigrationReviewDialog candidate={migration} session={s} onApplied={() => { setMigration(null); choose([]); setActivePage(''); setNotice('迁移已应用，请检查后保存版本'); }} onClose={() => { s.cancelPreparedImport(migration); setMigration(null); }}/>}
    {modalKind === 'designChecks' && designChecks && <DesignCheckPanel scene={scene} bytes={s.bytes} onClose={() => setDesignChecks(false)} onLocate={locateDiagnostic} returnFocus={() => dialogReturnTarget.current ?? designCheckTrigger.current}/>}
    {modalKind === 'resizeOpen' && resizeOpen && <ResizePanel key={pageId} session={s} pageId={pageId} onClose={() => setResizeOpen(false)} onLocate={finding => { setActivePage(finding.pageId); choose(finding.elementId ? [finding.elementId] : []); setInspector(true); if (compact) setPanels(false); dialogReturnTarget.current = viewport.current; fit(); }}/> }
    {modalKind === 'exportSettings' && exportSettings && <ExportPanel scene={scene} pageId={pageId} format={format} value={exportPreferences} onChange={setExportPreferences} onClose={() => setExportSettings(false)}/>}
    {modalKind === 'uploadDialog' && uploadDialog && <UploadOptionsDialog {...uploadDialog} onChoose={value => { const resolve = uploadPending.current; uploadPending.current = null; setUploadDialog(null); resolve?.(value); }}/>}
    {modalKind === 'svgPlan' && svgPlan && <SvgDownloadDialog {...svgPlan} onDownload={file => props.host.download(file)} onClose={() => setSvgPlan(null)} onFinish={message => { setNotice(message); setSvgPlan(null); }}/>}
    {modalKind === 'pdfTask' && pdfTask && <PdfExportDialog task={pdfTask} onClose={() => { pdfTask.cancel(); pdfTaskRef.current = null; setPdfTask(null); }} onFinish={setNotice}/>}
    {modalKind === 'discardConfirm' && <DialogFrame label="丢弃本地草稿" role="alertdialog" className="discard-dialog" canDismiss={!discarding} onRequestClose={() => setDiscardConfirm(false)}><strong>丢弃当前本地草稿？</strong>{discardError && <p role="alert">{discardError}</p>}<p>请先导出 .poster 备份。此操作清除草稿与撤销记录；正式版本保留。</p><div><button className="plain-button" disabled={discarding} onClick={() => setDiscardConfirm(false)}>取消</button><button className="button primary" disabled={discarding} onClick={async () => { setDiscarding(true); setDiscardError(''); try { await s.discardDraft(); setDiscardConfirm(false); setNotice('本地草稿已清除，请刷新页面打开最新版本'); } catch (reason) { setDiscardError(reason instanceof Error ? reason.message : String(reason)); } finally { setDiscarding(false); } }}>{discarding ? '正在清除…' : '确认丢弃'}</button></div></DialogFrame>}
{modalKind === 'shortcuts' && <DialogFrame label="键盘快捷键" className="shortcuts-dialog" onRequestClose={() => setShortcuts(false)}><button aria-label="关闭快捷键" className="dialog-close" onClick={() => setShortcuts(false)}>×</button><h2>让创作快一点</h2>{[['撤销 / 重做', 'Ctrl Z / Ctrl Shift Z'], ['保存版本', 'Ctrl S'], ['复制 / 剪切 / 粘贴', 'Ctrl C / X / V'], ['创建副本', 'Ctrl D'], ['全选当前页', 'Ctrl A'], ['组合 / 解组', 'Ctrl G / Ctrl Shift G'], ['添加文字 / 矩形', 'T / R'], ['临时平移 / 手形工具', '空格拖动 / H'], ['鼠标位置缩放', 'Ctrl 滚轮'], ['平移工作区', '滚轮 / 中键拖动'], ['移动 / 快速移动', '方向键 / Shift 方向键'], ['取消选择 / 退出演示', 'Esc']].map(([action, shortcut]) => <div key={action}><span>{action}</span><kbd>{shortcut}</kbd></div>)}<p>以下快捷键仅在设计画布工作区拥有焦点时生效。输入框保留原生编辑操作。macOS 使用 ⌘ 替代 Ctrl。复制粘贴支持不同项目之间的文字、图片和组合。先点击目标项目画布，再粘贴。</p></DialogFrame>}
</div></main></DialogFocusProvider>;
}
