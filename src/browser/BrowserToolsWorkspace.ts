import { ASSISTANT_URLS, requestAssistantHandoff } from './assistantHandoff';
import { readerRasterScale, readerThumbnailPages, ReaderTextCache, PDF_THUMB_MAX_PIXELS, PDF_THUMB_MAX_EDGE } from './pdfReaderBudget';
import { buildPdfAssistantExcerpt } from './pdfAssistantText';
import {PdfOcrSessionCache,pdfOcrLanguage,pdfOcrRasterScale,pdfOcrPageRange,PDF_OCR_MAX_BATCH_PAGES,createPdfOcrSession,type PdfOcrWorkerSession,type PdfOcrLanguage} from './pdfOcr';
import {emptyPdfStudyRecord,pdfStudyStorageKey,parsePdfStudyRecord,updatePdfStudyNote,togglePdfStudyBookmark,exportPdfStudyNotes,pdfPassagePageRange,rankPdfPagePassages,passageQueryTerms,MAX_NOTE_LENGTH,type PdfStudyRecord,type PdfPassage} from './pdfStudyNotes';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import {
  type BrowserToolId,
  CONVERTER_FORMAT_PRESETS,
  type ConverterCategory,
  type ConverterFormatPresetId,
  type SpreadsheetSheetData,
  type ZipInspectEntry,
  buildTarBytes,
  buildZipBytes,
  classifyConverterCategory,
  computeProgressPercent,
  computeSavingsLabel,
  detectArchiveSignature,
  detectToolForFilename,
  encodePngsToIco,
  exportTextToPdfBytes,
  extractOdtBytes,
  extractZipEntryBytes,
  filterConverterItems,
  formatFileSize,
  formatProgressSummary,
  getFileExtension,
  imagesToPdfBytes,
  inspectZipBytes,
  isBrowserToolsUrl,
  matchesConverterFormatPreset,
  mergePdfBytes,
  parseOdtXmlContent,
  parsePageRanges,
  parseSpreadsheetBytes,
  parseTarBytes,
  parseToolsRoute,
  renderMarkdownToSafeHtml,
  reorderAndRotatePdfBytes,
  rotatePdfBytes,
  sanitizeHtmlFragment,
  splitPdfBytes,
  splitPdfEveryPageBytes,
  spreadsheetRowsToCsv,
  stripFileExtension,
  stripRtfToText,
} from '../browserTools';
import {
  type WatermarkFontId,
  type WatermarkMode,
  type WatermarkPosition,
  type WatermarkRemovalStats,
  applyPdfWatermark,
  computeWatermarkPlacements,
  removePdfWatermarks,
} from '../pdfWatermark';
import {
  type ConversionLogSuite,
  type CultivationTelemetryReportSnapshot,
  type FileConversionLogEntry,
  type FileConversionLogInput,
  clearConversionLogs,
  formatReportDuration,
  formatShortTimestamp,
  generateTelemetryAndLogsPdfBytes,
  loadConversionLogs,
  recordConversionLog,
  summarizeConversionLogs,
} from '../sessionReport';
import { collectPersistedCultivationTelemetry } from '../sessionTelemetryCollector';
import {
  type PdfSecurityOptions,
  describePdfSecuritySummary,
  encryptPdfBytes,
  hasEffectivePdfProtection,
} from '../pdfSecurity';
import {
  type AnkiStudyRating,
  OCRI_LOCAL_DECK_STORAGE_KEY,
  type SyncedAnkiCard,
  computeDeckMasteryStats,
  deriveStableCardId,
  normalizeRoomCode,
  readStoredActiveArenaRoom,
  writeStoredActiveArenaRoom,
} from '../ankiSync';
import {
  AnkiDeckSyncClient,
  type AnkiDeckSyncClientSnapshot,
} from '../ankiWsClient';

let pdfJsPromise: Promise<typeof import('pdfjs-dist')> | null = null;
let pdfLibPromise: Promise<typeof import('pdf-lib')> | null = null;

async function loadPdfJs(): Promise<typeof import('pdfjs-dist')> {
  // PDF.js's modern build requires newer browser primitives (e.g. Uint8Array.toHex).
  // The matched legacy main/worker pair supports older Chromium/WebViews and stays lazy.
  pdfJsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs').then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    return pdfjs;
  });
  return pdfJsPromise;
}

async function loadPdfLib(): Promise<typeof import('pdf-lib')> {
  pdfLibPromise ??= import('pdf-lib');
  return pdfLibPromise;
}

type ImageFormat = 'image/png' | 'image/jpeg' | 'image/webp' | 'ico' | 'pdf';
type ImageFilter = 'none' | 'grayscale' | 'sepia' | 'invert' | 'contrast';
type PdfToolMode = 'merge' | 'split' | 'rotate' | 'img2pdf' | 'pdf2img' | 'watermark' | 'protect' | 'organize';
type PdfTheme = 'paper' | 'sepia' | 'night';
type BatchItemStatus = 'queued' | 'processing' | 'done' | 'error';
type OperationPhase = 'idle' | 'running' | 'success' | 'error';

interface OperationProgressState {
  phase: OperationPhase;
  scope: BrowserToolId;
  title: string;
  detail: string;
  percent: number;
  completedCount: number;
  totalCount: number;
}

interface ImageQueueItem {
  id: string;
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  naturalWidth: number;
  naturalHeight: number;
  bitmapUrl: string;
}

interface ZipEditableEntry extends ZipInspectEntry {
  bytes: Uint8Array;
}

interface PdfQueueItem {
  id: string;
  name: string;
  bytes: Uint8Array;
  pageCount: number;
}

interface LoadedDocumentState {
  name: string;
  ext: string;
  bytes: Uint8Array;
  kind: 'prose' | 'spreadsheet' | 'code';
  safeHtml: string;
  plainText: string;
  rawSource: string;
  sheets: SpreadsheetSheetData[];
  activeSheetIdx: number;
  sheetSearch: string;
  showSource: boolean;
}

interface ConverterQueueItem {
  id: string;
  name: string;
  bytes: Uint8Array;
  mime: string;
  tool: BrowserToolId;
  status?: BatchItemStatus;
  outputDetail?: string;
}

export interface BrowserToolsWorkspaceCallbacks {
  onOpenAssistant?: (url: string) => void;
  onStatus?: (msg: string) => void;
  onToolRouteChange?: (toolId: BrowserToolId) => void;
  getCultivationTelemetry?: () => CultivationTelemetryReportSnapshot;
}

export class BrowserToolsWorkspace {
  private readonly host: HTMLElement;
  private readonly callbacks: BrowserToolsWorkspaceCallbacks;
  private activeTool: BrowserToolId = 'overview';
  private destroyed = false;

  // Image Studio state
  private imageQueue: ImageQueueItem[] = [];
  private activeImageId: string | null = null;
  private imgFormat: ImageFormat = 'image/webp';
  private imgQuality = 0.88;
  private imgWidth = 0;
  private imgHeight = 0;
  private imgLockAspect = true;
  private imgRotation = 0;
  private imgFlipH = false;
  private imgFlipV = false;
  private imgFilter: ImageFilter = 'none';
  private imgPreviewBytesLen = 0;
  private imgRenderSeq = 0;
  private imageBusy = false;

  // ZIP Archive Studio state
  private zipArchiveName = 'archive.zip';
  private zipEntries: ZipEditableEntry[] = [];
  private zipCompression = 6;
  private zipSearchQuery = '';
  private zipRenamingPath: string | null = null;
  private zipNewFolderOpen = false;
  private zipSelectedPaths = new Set<string>();
  private zipBusy = false;

  // PDF Toolkit state
  private pdfToolMode: PdfToolMode = 'merge';
  private pdfMergeQueue: PdfQueueItem[] = [];
  private pdfSingleItem: PdfQueueItem | null = null;
  private pdfPageRangeSpec = '1-2';
  private pdfRotateDeg: 90 | 180 | 270 = 90;
  private pdfImgToPdfQueue: ImageQueueItem[] = [];
  private pdfImgPageSize: 'fit' | 'a4' | 'letter' = 'a4';
  private pdfImgMarginPt = 28;
  private pdfToImgFormat: 'image/png' | 'image/jpeg' = 'image/png';
  private pdfToImgScale = 2;
  private pdfWatermarkActionMode: 'add' | 'remove' = 'add';
  private pdfWatermarkMode: WatermarkMode = 'text';
  private pdfWatermarkQueue: PdfQueueItem[] = [];
  private pdfWatermarkSelectedId: string | null = null;
  private pdfWatermarkPreviewPage = 1;
  private pdfWatermarkText = 'CONFIDENTIAL';
  private pdfWatermarkFont: WatermarkFontId = 'helvetica';
  private pdfWatermarkOpacity = 0.24;
  private pdfWatermarkSize = 42;
  private pdfWatermarkColor = '#334155';
  private pdfWatermarkRotation = 32;
  private pdfWatermarkPosition: WatermarkPosition = 'diagonal';
  private pdfWatermarkTileSpacing = 220;
  private pdfWatermarkPageRange = '';
  private pdfWatermarkImageName = '';
  private pdfWatermarkImageBytes: Uint8Array | null = null;
  private pdfWatermarkImageMime: 'image/png' | 'image/jpeg' = 'image/png';
  private pdfWatermarkImageScalePct = 28;
  private pdfWatermarkImageBitmap: HTMLImageElement | null = null;
  private pdfWatermarkImageUrl = '';
  private pdfWmRemoveTagged = true;
  private pdfWmRemoveAnnots = true;
  private pdfWmRemoveStamps = false;
  private pdfWmRemoveXObjects = true;
  private pdfWmRemoveTextMatch = '';
  private pdfWmPreviewShowCleaned = true;
  private pdfWmLastRemovalStats: WatermarkRemovalStats | null = null;
  private pdfWmPreviewRemovalStats: WatermarkRemovalStats | null = null;
  private pdfWmLastOutput: { name: string; bytes: Uint8Array } | null = null;
  private pdfWmBaseCacheKey = '';
  private pdfWmBaseCanvas: HTMLCanvasElement | null = null;
  private pdfWmBasePageWidthPt = 595.28;
  private pdfWmBasePageHeightPt = 841.89;
  private pdfWmPreviewSeq = 0;
  private pdfWmPreviewDebounceTimer: number | null = null;
  private pdfWmPreviewRafId: number | null = null;
  private pdfMetaTitle = '';
  private pdfMetaAuthor = '';
  private pdfStripMeta = false;
  private pdfProtectQueue: PdfQueueItem[] = [];
  private pdfSecEnabled = false;
  private pdfSecUserPassword = '';
  private pdfSecOwnerPassword = '';
  private pdfSecShowPasswords = false;
  private pdfSecAllowPrinting = true;
  private pdfSecAllowCopying = true;
  private pdfSecAllowModifying = false;
  private pdfSecLastOutput: { name: string; bytes: Uint8Array } | null = null;
  private pdfOrgPages: Array<{ id: string; originalIndex: number; rotationDelta: number; selected: boolean }> = [];
  private pdfOrgLastOutput: { name: string; bytes: Uint8Array } | null = null;
  private pdfToolBusy = false;

  // PDF Reader state
  private readerPdfName = '';
  private readerPdfBytes: Uint8Array | null = null;
  private readerPdfTask: PDFDocumentLoadingTask | null = null;
  private readerPdfDoc: PDFDocumentProxy | null = null;
  private readerPageNum = 1;
  private readerTotalPages = 0;
  private readerZoom: number | 'fit' = 'fit';
  private readerAiScope: 'page' | 'document' = 'page';
  private readerRotation = 0;
  private readerTheme: PdfTheme = 'paper';
  private readerShowThumbs = false;
  private readerPanel: 'search' | 'more' | 'ai' | 'study' | null = null;
  private readerStudy:PdfStudyRecord=emptyPdfStudyRecord();
  private readerStudyKey:string|null=null;
  private readerStudyDirty=false;
  private readerStudyTimer:number|null=null;
  private readonly flushPdfStudyOnHide=()=>this.flushPdfStudy();
  private readerStudyStatus='Notes stay on this device.';
  private readerOcrCache=new PdfOcrSessionCache();
  private readerOcrLanguage:PdfOcrLanguage='eng';
  private readerOcrJob:{controller:AbortController;page:number;doc:PDFDocumentProxy;batch:boolean;completed:number;total:number;recognized:number;skipped:number;empty:number;engineStarts:number}|null=null;
  private readerOcrBatchOpen=false;
  private readerOcrBatchStart=0;
  private readerOcrBatchEnd=0;
  private readerOcrSkipNative=true;
  private readerOcrBatchStatus='Select up to 10 pages to recognize in one run.';
  private readerOcrBatchEngineStarts=0;
  private readerOcrStatus='';
  private readerOcrStatusPage=0;
  private readerOcrRenderTask:RenderTask|null=null;
  private readerPassageSeq=0;
  private readerPassageQuery='';
  private readerPassageScope:'page'|'nearby'='page';
  private readerPassageResults:PdfPassage[]=[];
  private readerPassageStatus='Find relevant text from this PDF without an AI service.';
  private readerLoadSeq = 0;
  private readerSearchSeq = 0;
  private readerThumbSeq = 0;
  private readerThumbTask: RenderTask | null = null;
  private readerSearchQuery = '';
  private readerSearchMatches: Array<{ page: number; count: number }> = [];
  private readerSearchMatchIdx = -1;
  private readerPageTexts = new ReaderTextCache();
  private readerRenderSeq = 0;
  private readerRenderTask: RenderTask | null = null;
  private readerPendingLockedPdf: { name: string; bytes: Uint8Array; wrongPassword: boolean } | null = null;
  private readerAllowCopy = true;
  private readerAllowPrint = true;
  private readerHasRestrictions = false;

  // Document Reader state
  private docState: LoadedDocumentState | null = null;
  private docPanel: 'ai'|'export'|null=null;
  private practiceSharingOpen=false;

  // Multi-File Batch Converter state
  private converterQueue: ConverterQueueItem[] = [];
  private converterTargetImage: 'webp' | 'png' | 'jpeg' = 'webp';
  private converterTargetDoc: 'pdf' | 'html' | 'txt' | 'md' = 'pdf';
  private converterTargetArchive: 'zip' | 'tar' = 'zip';
  private converterCategory: ConverterCategory = 'all';
  private converterFormatPreset: ConverterFormatPresetId = 'all';
  private converterSearchQuery = '';
  private converterBusy = false;

  // Session Telemetry & Conversion Report state
  private conversionLogs: FileConversionLogEntry[] = loadConversionLogs();
  private reportTitle = 'Serpent Peaks -- Cultivation & Conversion Report';
  private reportCallsign = 'Jade Cultivator';
  private reportPageSize: 'a4' | 'letter' = 'a4';
  private reportIncludeCultivation = true;
  private reportIncludeMilestones = true;
  private reportIncludeLogs = true;
  private reportLogSuiteFilter: 'all' | ConversionLogSuite = 'all';
  private reportBusy = false;

  // Ocrianano Study Assistant & OCR state
  private ocriName = 'Sample Study Notes.txt';
  private ocriBytes: Uint8Array | null = new TextEncoder().encode(
    "# Introduction to Quantum Mechanics & Waves\n\n" +
    "Newton's Second Law states that force equals mass times acceleration: F = ma.\n" +
    "In quantum physics, wave-particle duality explains that light and matter exhibit both wave-like and particle-like properties.\n" +
    "The Schrödinger equation governs how quantum states change over time in a system."
  );
  private ocriText =
    "# Introduction to Quantum Mechanics & Waves\n\n" +
    "Newton's Second Law states that force equals mass times acceleration: F = ma.\n" +
    "In quantum physics, wave-particle duality explains that light and matter exhibit both wave-like and particle-like properties.\n" +
    "The Schrödinger equation governs how quantum states change over time in a system.";
  private ocriSummary =
    "• Newton's Second Law: F = ma (Force equals mass times acceleration).\n" +
    "• Wave-Particle Duality: Light and matter exhibit both wave and particle characteristics.\n" +
    "• Schrödinger Equation: Governs quantum state evolution over time.";
  private ocriDeckId = 'ocri_sample_quantum';
  private ocriDeckRevision = 0;
  private ocriFlashcards: SyncedAnkiCard[] = [
    {
      id: deriveStableCardId("What does Newton's Second Law state?", "F = ma (Force equals mass times acceleration).", 0),
      q: "What does Newton's Second Law state?",
      a: "F = ma (Force equals mass times acceleration).",
      tags: ['ocrianano', 'physics'],
      flipped: false,
      mastery: 0,
      reviewCount: 0,
      lastRating: null,
      lastReviewedBy: null,
      updatedAtMs: 0,
    },
    {
      id: deriveStableCardId("What is wave-particle duality?", "The concept that light and matter exhibit both wave-like and particle-like properties.", 1),
      q: "What is wave-particle duality?",
      a: "The concept that light and matter exhibit both wave-like and particle-like properties.",
      tags: ['ocrianano', 'quantum'],
      flipped: false,
      mastery: 0,
      reviewCount: 0,
      lastRating: null,
      lastReviewedBy: null,
      updatedAtMs: 0,
    },
    {
      id: deriveStableCardId("What does the Schrödinger equation govern?", "How quantum states change over time in a physical system.", 2),
      q: "What does the Schrödinger equation govern?",
      a: "How quantum states change over time in a physical system.",
      tags: ['ocrianano', 'quantum'],
      flipped: false,
      mastery: 0,
      reviewCount: 0,
      lastRating: null,
      lastReviewedBy: null,
      updatedAtMs: 0,
    },
  ];
  private ocriQuiz: Array<{ q: string; options: string[]; correctIdx: number; selectedIdx: number | null }> = [
    {
      q: "Which equation represents Newton's Second Law?",
      options: ["E = mc²", "F = ma", "PV = nRT", "F = G(m1m2)/r²"],
      correctIdx: 1,
      selectedIdx: null,
    },
    {
      q: "What does wave-particle duality describe?",
      options: [
        "Only light behaves as waves",
        "Only electrons behave as particles",
        "Light and matter exhibit both wave-like and particle-like properties",
        "Gravity curves spacetime",
      ],
      correctIdx: 2,
      selectedIdx: null,
    },
  ];
  private ocriActiveTab: 'text' | 'summary' | 'flashcards' | 'quiz' = 'summary';
  private ocriBusy = false;
  private ocriSyncClient: AnkiDeckSyncClient | null = null;
  private ocriSyncRoomInput = '';
  private ocriSyncPeerName = 'Scholar';
  private ocriSyncSnapshot: AnkiDeckSyncClientSnapshot | null = null;
  private ocriAddCardOpen = false;

  // Status banner & active operation progress
  private statusText = 'Drop any image, ZIP archive, PDF, or office document to begin.';
  private statusTone: 'neutral' | 'ok' | 'error' = 'neutral';
  private progressState: OperationProgressState = {
    phase: 'idle',
    scope: 'overview',
    title: '',
    detail: '',
    percent: 0,
    completedCount: 0,
    totalCount: 0,
  };
  private progressAutoHideTimer: number | null = null;
  private progressCardMountedPhase: OperationPhase = 'idle';

  private fileInputEl!: HTMLInputElement;
  private folderAddInputEl!: HTMLInputElement;
  private sidebarNavEl!: HTMLElement;
  private topMetaEl!: HTMLElement;
  private statusBannerEl!: HTMLElement;
  private progressHostEl!: HTMLElement;
  private stageEl!: HTMLElement;

  constructor(host: HTMLElement, callbacks: BrowserToolsWorkspaceCallbacks = {}) {
    this.host = host;
    this.callbacks = callbacks;
    this.mountShell();
    window.addEventListener('pagehide',this.flushPdfStudyOnHide);
    this.render();
  }

  public getActiveTool(): BrowserToolId {
    return this.activeTool;
  }

  public setActiveTool(tool: BrowserToolId, notify = false): void {
    if (this.activeTool === tool) return;
    this.activeTool = tool;
    if (tool === 'report') {
      this.conversionLogs = loadConversionLogs();
    }
    if (tool === 'ocrianano') {
      this.initOcriSyncIfNeeded();
    }
    if (this.progressState.phase !== 'running' && this.progressState.scope !== tool) {
      this.dismissProgress();
    }
    this.render();
    if (notify) {
      this.callbacks.onToolRouteChange?.(tool);
    }
  }

  public async openFiles(fileList: FileList | File[]): Promise<void> {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    if (this.activeTool === 'ocrianano') {
      await this.loadOcriFileBytes(files[0].name, new Uint8Array(await files[0].arrayBuffer()));
      return;
    }

    // If user is in Batch Converter, append files to converter queue
    if (this.activeTool === 'converter') {
      await this.addFilesToConverterQueue(files);
      return;
    }

    const firstTool = detectToolForFilename(files[0].name);

    // If user is currently in ZIP Archive and drops non-zip files, add them to the open ZIP archive!
    if (this.activeTool === 'zip' && files.some((f) => getFileExtension(f.name) !== 'zip')) {
      await this.addFilesToZipArchive(files);
      return;
    }

    // If user is in PDF Toolkit Merge, Watermark, or Images->PDF, route dropped files directly
    if (
      this.activeTool === 'pdf-tools' &&
      this.pdfToolMode === 'merge' &&
      files.every((f) => getFileExtension(f.name) === 'pdf')
    ) {
      await this.addFilesToPdfMerge(files);
      return;
    }
    if (
      this.activeTool === 'pdf-tools' &&
      this.pdfToolMode === 'watermark' &&
      files.every((f) => getFileExtension(f.name) === 'pdf')
    ) {
      await this.addFilesToPdfWatermarkQueue(files);
      return;
    }
    if (
      this.activeTool === 'pdf-tools' &&
      this.pdfToolMode === 'protect' &&
      files.every((f) => getFileExtension(f.name) === 'pdf')
    ) {
      await this.addFilesToPdfProtectQueue(files);
      return;
    }
    if (
      this.activeTool === 'pdf-tools' &&
      this.pdfToolMode === 'watermark' &&
      files.length === 1 &&
      detectToolForFilename(files[0].name) === 'image'
    ) {
      await this.setWatermarkImageFile(files[0]);
      return;
    }
    if (
      this.activeTool === 'pdf-tools' &&
      this.pdfToolMode === 'img2pdf' &&
      files.every((f) => detectToolForFilename(f.name) === 'image')
    ) {
      await this.addImagesToPdfImgQueue(files);
      return;
    }

    // Multi-file image drop routes straight to Image Studio queue
    if (files.every((f) => detectToolForFilename(f.name) === 'image')) {
      await this.loadImagesIntoStudio(files);
      return;
    }

    // Multi-PDF drop routes straight to PDF Merge
    if (files.length > 1 && files.every((f) => getFileExtension(f.name) === 'pdf')) {
      this.pdfToolMode = 'merge';
      this.activeTool = 'pdf-tools';
      await this.addFilesToPdfMerge(files);
      this.callbacks.onToolRouteChange?.('pdf-tools');
      return;
    }

    // Otherwise load first file into its smart-detected suite
    const primary = files[0];
    const bytes = new Uint8Array(await primary.arrayBuffer());
    await this.openSingleNamedBytes(primary.name, bytes, primary.type, firstTool);
  }

  private async openSingleNamedBytes(
    name: string,
    bytes: Uint8Array,
    mimeHint = '',
    forcedTool?: BrowserToolId,
  ): Promise<void> {
    const targetTool = forcedTool ?? detectToolForFilename(name);
    if (targetTool === 'image') {
      const item = await this.createImageItemFromBytes(name, bytes, mimeHint || this.guessImageMime(name));
      this.imageQueue.push(item);
      this.selectImageItem(item.id);
      this.activeTool = 'image';
      this.callbacks.onToolRouteChange?.('image');
      this.setStatus(`Loaded ${name} (${item.naturalWidth}×${item.naturalHeight} · ${formatFileSize(bytes.byteLength)})`, 'ok');
      this.render();
      return;
    }

    if (targetTool === 'zip') {
      await this.loadZipArchiveBytes(name, bytes);
      return;
    }

    if (targetTool === 'pdf-reader') {
      await this.loadPdfIntoReader(name, bytes);
      return;
    }

    if (targetTool === 'pdf-tools') {
      await this.loadPdfIntoToolkitSingle(name, bytes, true);
      return;
    }

    if (targetTool === 'doc-reader') {
      await this.loadDocumentBytes(name, bytes);
      return;
    }

    if (targetTool === 'converter') {
      this.converterQueue.push({
        id: `conv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        bytes,
        mime: mimeHint || 'application/octet-stream',
        tool: targetTool,
        status: 'queued',
      });
      this.activeTool = 'converter';
      this.callbacks.onToolRouteChange?.('converter');
      this.setStatus(`Added ${name} (${formatFileSize(bytes.byteLength)}) to Batch Converter.`, 'ok');
      this.render();
      return;
    }

    this.setStatus(`Unsupported extension for "${name}". Try opening in Document Reader or adding to a ZIP archive.`, 'error');
    this.render();
  }

  private mountShell(): void {
    this.host.innerHTML = `
      <div class="bt-workspace" id="btWorkspaceRoot">
        <aside class="bt-sidebar" aria-label="Browser Tool Suites">
          <div class="bt-sidebar-head">
            <span class="bt-sidebar-title">Study center</span>
            <button type="button" class="bt-primary-btn bt-open-trigger" id="btGlobalOpenBtn">+ Open Files</button>
          </div>
          <nav class="bt-nav" id="btSidebarNav"></nav>
          <div class="bt-sidebar-foot">
            <span>Local Client Processing</span>
            <span class="bt-sidebar-sub">Images · ZIP · PDF · DOCX · XLSX · ODT</span>
          </div>
        </aside>
        <section class="bt-main">
          <header class="bt-topbar">
            <div class="bt-top-meta" id="btTopMeta"></div>
            <div class="bt-top-actions">
              <button type="button" class="bt-ghost-btn" id="btTopOpenBtn">Choose Files</button>
            </div>
          </header>
          <div class="bt-status-banner" id="btStatusBanner" role="status"></div>
          <div class="bt-progress-host is-hidden" id="btProgressHost" aria-live="polite"></div>
          <div class="bt-stage" id="btStage"></div>
        </section>
        <input type="file" id="btGlobalFileInput" class="hidden" multiple />
        <input type="file" id="btZipAddFileInput" class="hidden" multiple />
      </div>
    `;

    this.fileInputEl = this.host.querySelector('#btGlobalFileInput')!;
    this.folderAddInputEl = this.host.querySelector('#btZipAddFileInput')!;
    this.sidebarNavEl = this.host.querySelector('#btSidebarNav')!;
    this.topMetaEl = this.host.querySelector('#btTopMeta')!;
    this.statusBannerEl = this.host.querySelector('#btStatusBanner')!;
    this.progressHostEl = this.host.querySelector('#btProgressHost')!;
    this.stageEl = this.host.querySelector('#btStage')!;

    this.host.querySelector('#btGlobalOpenBtn')?.addEventListener('click', () => {
      this.triggerFilePickerForActiveTool();
    });
    this.host.querySelector('#btTopOpenBtn')?.addEventListener('click', () => {
      this.triggerFilePickerForActiveTool();
    });

    this.fileInputEl.addEventListener('change', () => {
      if (this.fileInputEl.files && this.fileInputEl.files.length > 0) {
        void this.openFiles(this.fileInputEl.files);
      }
      this.fileInputEl.value = '';
    });

    this.folderAddInputEl.addEventListener('change', () => {
      if (this.folderAddInputEl.files && this.folderAddInputEl.files.length > 0) {
        void this.addFilesToZipArchive(Array.from(this.folderAddInputEl.files));
      }
      this.folderAddInputEl.value = '';
    });

    const rootEl = this.host.querySelector<HTMLElement>('#btWorkspaceRoot')!;
    rootEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      rootEl.classList.add('is-dragover');
    });
    rootEl.addEventListener('dragleave', (e) => {
      if (e.target === rootEl) {
        rootEl.classList.remove('is-dragover');
      }
    });
    rootEl.addEventListener('drop', (e) => {
      e.preventDefault();
      rootEl.classList.remove('is-dragover');
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        void this.openFiles(e.dataTransfer.files);
      }
    });

    this.sidebarNavEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-tool-id]');
      if (!btn || !btn.dataset.toolId) return;
      this.setActiveTool(btn.dataset.toolId as BrowserToolId, true);
    });
  }

  private triggerFilePickerForActiveTool(): void {
    const acceptMap: Record<BrowserToolId, string> = {
      overview: '',
      image: 'image/*',
      zip: '.zip,application/zip',
      'pdf-tools': this.pdfToolMode === 'img2pdf' ? 'image/*' : '.pdf,application/pdf',
      'pdf-reader': '.pdf,application/pdf',
      'doc-reader': '.docx,.odt,.xlsx,.xls,.ods,.csv,.tsv,.md,.markdown,.txt,.log,.json,.xml,.html,.htm,.rtf',
      converter: '',
      report: '',
      ocrianano: '.pdf,.docx,.odt,.rtf,.txt,.md,.markdown',
    };
    this.fileInputEl.accept = acceptMap[this.activeTool] ?? '';
    this.fileInputEl.click();
  }

  private appendConversionLog(input: FileConversionLogInput): void {
    this.conversionLogs = recordConversionLog(input);
  }

  private setStatus(message: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
    this.statusText = message;
    this.statusTone = tone;
    if (this.statusBannerEl) {
      this.statusBannerEl.textContent = message;
      this.statusBannerEl.className = `bt-status-banner is-${tone}`;
    }
    this.callbacks.onStatus?.(message);
  }

  private render(): void {
    if (this.destroyed) return;
    const navItems: Array<{ id: BrowserToolId; label: string; count?: string }> = [
      { id: 'overview', label: 'Study home' },
      {
        id: 'image',
        label: 'Image Studio',
        count: this.imageQueue.length > 0 ? String(this.imageQueue.length) : undefined,
      },
      {
        id: 'zip',
        label: 'ZIP Archive',
        count: this.zipEntries.length > 0 ? String(this.zipEntries.length) : undefined,
      },
      { id: 'pdf-tools', label: 'PDF Toolkit' },
      {
        id: 'pdf-reader',
        label: 'PDFs',
        count: this.readerTotalPages > 0 ? `${this.readerTotalPages}p` : undefined,
      },
      { id: 'doc-reader', label: 'Docs' },
      {
        id: 'converter',
        label: 'Batch Converter',
        count: this.converterQueue.length > 0 ? String(this.converterQueue.length) : undefined,
      },
      {
        id: 'report',
        label: 'Session Report',
        count: this.conversionLogs.length > 0 ? String(this.conversionLogs.length) : undefined,
      },
      {
        id: 'ocrianano',
        label: 'Practice',
        count: this.ocriFlashcards.length > 0 ? `${this.ocriFlashcards.length} cards` : undefined,
      },
    ];

    this.flushPdfStudy();
    if(this.activeTool!=='pdf-reader'){this.readerPassageSeq++;this.cancelReaderOcr();}
    this.cancelReaderPaint();
    this.host.querySelector('#btWorkspaceRoot')?.classList.toggle('is-reading', this.activeTool === 'pdf-reader');
    const primaryTools = ['overview','pdf-reader','doc-reader','ocrianano'];
    const renderNav = (item: typeof navItems[number]) => `
      <button type="button" class="bt-nav-btn ${this.activeTool === item.id ? 'is-active' : ''}" data-tool-id="${item.id}" ${this.activeTool === item.id ? 'aria-current="page"' : ''}>
        <span>${item.label}</span>${item.count ? `<span class="bt-nav-count">${item.count}</span>` : ''}
      </button>`;
    const advanced = navItems.filter(item=>!primaryTools.includes(item.id));
    const expanded = this.sidebarNavEl.querySelector<HTMLDetailsElement>('details')?.open || advanced.some(item=>item.id===this.activeTool);
    this.sidebarNavEl.innerHTML = primaryTools.map(id=>renderNav(navItems.find(item=>item.id===id)!)).join('')+
      `<details class="bt-advanced-nav" ${expanded?'open':''}><summary>File tools</summary><div>${advanced.map(renderNav).join('')}</div></details>`;

    this.renderTopMeta();
    this.statusBannerEl.textContent = this.statusText;
    this.statusBannerEl.className = `bt-status-banner is-${this.statusTone}`;
    this.syncProgressHost();

    switch (this.activeTool) {
      case 'overview':
        this.renderOverviewStage();
        break;
      case 'image':
        this.renderImageStage();
        break;
      case 'zip':
        this.renderZipStage();
        break;
      case 'pdf-tools':
        this.renderPdfToolkitStage();
        break;
      case 'pdf-reader':
        this.renderPdfReaderStage();
        break;
      case 'doc-reader':
        this.renderDocReaderStage();
        break;
      case 'converter':
        this.renderBatchConverterStage();
        break;
      case 'report':
        this.renderSessionReportStage();
        break;
      case 'ocrianano':
        this.renderOcriStage();
        break;
    }
  }

  private renderTopMeta(): void {
    const titleMap: Record<BrowserToolId, string> = {
      overview: 'Portal File & Document Workbench',
      image: 'Image Converter & Transform Studio',
      zip: 'ZIP Archive Inspector & Builder',
      'pdf-tools': 'PDF Toolkit · Merge, Split, Rotate, Watermark & Protect',
      'pdf-reader': 'PDF Document Reader',
      'doc-reader': 'Document Reader & Format Converter',
      converter: 'Multi-File Batch Format Converter',
      report: 'Cultivation Telemetry & Conversion PDF Report',
      ocrianano: 'Ocrianano — AI & Deterministic Study Assistant & OCR',
    };
    const metaParts: string[] = [titleMap[this.activeTool]];
    if (this.activeTool === 'image') {
      const item = this.getActiveImageItem();
      if (item) {
        metaParts.push(item.name);
        metaParts.push(`${item.naturalWidth}×${item.naturalHeight}`);
        metaParts.push(formatFileSize(item.bytes.byteLength));
      }
    } else if (this.activeTool === 'zip' && this.zipEntries.length > 0) {
      const filesCount = this.zipEntries.filter((e) => !e.dir).length;
      const totalRaw = this.zipEntries.reduce((s, e) => s + e.uncompressedSize, 0);
      metaParts.push(this.zipArchiveName);
      metaParts.push(`${filesCount} files`);
      metaParts.push(formatFileSize(totalRaw));
    } else if (this.activeTool === 'pdf-reader' && this.readerPdfDoc) {
      metaParts.push(this.readerPdfName);
      metaParts.push(`Page ${this.readerPageNum} of ${this.readerTotalPages}`);
      if (this.readerPdfBytes) metaParts.push(formatFileSize(this.readerPdfBytes.byteLength));
    } else if (this.activeTool === 'doc-reader' && this.docState) {
      metaParts.push(this.docState.name);
      metaParts.push(this.docState.ext.toUpperCase());
      metaParts.push(formatFileSize(this.docState.bytes.byteLength));
    } else if (this.activeTool === 'converter' && this.converterQueue.length > 0) {
      metaParts.push(`${this.converterQueue.length} files queued`);
    } else if (this.activeTool === 'report') {
      metaParts.push(`${this.conversionLogs.length} conversion log${this.conversionLogs.length === 1 ? '' : 's'}`);
    }

    this.topMetaEl.innerHTML = metaParts
      .map((part, idx) =>
        idx === 0
          ? `<strong class="bt-top-title">${this.escapeHtml(part)}</strong>`
          : `<span class="bt-top-sep" aria-hidden="true">·</span><span class="bt-top-detail">${this.escapeHtml(part)}</span>`,
      )
      .join('');
  }

  // ==================== 1. OVERVIEW STAGE ====================

  private renderOverviewStage(): void {
    this.stageEl.innerHTML = `
      <div class="bt-overview bt-calm-home">
        <header class="bt-calm-intro"><span>YOUR STUDY SPACE</span><h1>What are you learning today?</h1><p>Open a document, read at your own pace, or turn notes into practice.</p></header>
        <div class="bt-dropzone" id="btOverviewDropBtn" tabindex="0" role="button" aria-label="Drop or select any supported file">
          <div class="bt-drop-title">Open a file</div><div class="bt-drop-sub">Choose or drop a PDF, document, image or archive. Files stay on your device.</div>
        </div>
        <div class="bt-tool-grid bt-primary-tools">
          <article class="bt-tool-card"><h3>Read a PDF</h3><p>Focus on one page, find text, or share a passage with your assistant.</p><button type="button" class="bt-ghost-btn" data-launch-tool="pdf-reader">PDF reader</button></article>
          <article class="bt-tool-card"><h3>Read a document</h3><p>Open Word, text and spreadsheet files in one place.</p><button type="button" class="bt-ghost-btn" data-launch-tool="doc-reader">Document reader</button></article>
          <article class="bt-tool-card"><h3>Practice &amp; notes</h3><p>Review extracted text, flashcards and quizzes.</p><button type="button" class="bt-ghost-btn" data-launch-tool="ocrianano">Study tools</button></article>
        </div>
        <details class="bt-more-tools"><summary>More file tools</summary><div class="bt-tool-grid">
          ${[['image','Image studio','Resize, transform and convert images.'],['zip','ZIP tools','Inspect, extract or build an archive.'],['pdf-tools','PDF toolkit','Merge, split, rotate and protect PDFs.'],['converter','Batch converter','Convert multiple files together.'],['report','Session report','Export activity and conversion reports.']].map(([id,title,copy])=>`<article class="bt-tool-card"><h3>${title}</h3><p>${copy}</p><button type="button" class="bt-ghost-btn" data-launch-tool="${id}">Open</button></article>`).join('')}
        </div></details>
      </div>`;

    this.stageEl.querySelector('#btOverviewDropBtn')?.addEventListener('click', () => {
      this.fileInputEl.accept = '';
      this.fileInputEl.click();
    });
    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-launch-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.launchTool as BrowserToolId;
        this.setActiveTool(id, true);
      });
    });
  }

  // ==================== 2. IMAGE STUDIO ====================

  private guessImageMime(name: string): string {
    const ext = getFileExtension(name);
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'webp') return 'image/webp';
    if (ext === 'svg') return 'image/svg+xml';
    if (ext === 'gif') return 'image/gif';
    if (ext === 'bmp') return 'image/bmp';
    if (ext === 'ico') return 'image/x-icon';
    return 'image/png';
  }

  private async createImageItemFromBytes(
    name: string,
    bytes: Uint8Array,
    mimeType: string,
  ): Promise<ImageQueueItem> {
    const blob = new Blob([this.toBlobPart(bytes)], { type: mimeType || 'image/png' });
    const bitmapUrl = URL.createObjectURL(blob);
    const dims = await this.measureImageUrl(bitmapUrl);
    return {
      id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      mimeType,
      bytes,
      naturalWidth: dims.width,
      naturalHeight: dims.height,
      bitmapUrl,
    };
  }

  private measureImageUrl(url: string): Promise<{ width: number; height: number }> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        resolve({
          width: Math.max(1, img.naturalWidth || img.width || 256),
          height: Math.max(1, img.naturalHeight || img.height || 256),
        });
      };
      img.onerror = () => reject(new Error('Could not decode image file.'));
      img.src = url;
    });
  }

  private async loadImagesIntoStudio(files: File[]): Promise<void> {
    let loaded = 0;
    for (const f of files) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const item = await this.createImageItemFromBytes(f.name, bytes, f.type || this.guessImageMime(f.name));
        this.imageQueue.push(item);
        if (loaded === 0) {
          this.selectImageItem(item.id);
        }
        loaded++;
      } catch (err) {
        this.setStatus(
          `Failed to load ${f.name}: ${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    }
    this.activeTool = 'image';
    this.callbacks.onToolRouteChange?.('image');
    if (loaded > 0) {
      this.setStatus(`Loaded ${loaded} image${loaded === 1 ? '' : 's'} into Image Studio.`, 'ok');
    }
    this.render();
  }

  private selectImageItem(id: string): void {
    this.activeImageId = id;
    const item = this.imageQueue.find((i) => i.id === id);
    if (item) {
      this.imgWidth = item.naturalWidth;
      this.imgHeight = item.naturalHeight;
      this.imgRotation = 0;
      this.imgFlipH = false;
      this.imgFlipV = false;
      this.imgFilter = 'none';
      this.imgPreviewBytesLen = item.bytes.byteLength;
    }
  }

  private getActiveImageItem(): ImageQueueItem | null {
    if (!this.activeImageId) return this.imageQueue[0] ?? null;
    return this.imageQueue.find((i) => i.id === this.activeImageId) ?? this.imageQueue[0] ?? null;
  }

  private renderImageStage(): void {
    const active = this.getActiveImageItem();
    if (!active) {
      this.stageEl.innerHTML = `
        <div class="bt-empty-panel">
          <h3>Image Converter &amp; Transform Studio</h3>
          <p>Drop PNG, JPEG, WebP, SVG, GIF, BMP, or ICO files here to convert formats, resize, rotate, apply color filters, or build multi-size .ico &amp; PDF exports.</p>
          <button type="button" class="bt-primary-btn" id="btImgPickBtn">Select Image(s)</button>
        </div>
      `;
      this.stageEl.querySelector('#btImgPickBtn')?.addEventListener('click', () => {
        this.triggerFilePickerForActiveTool();
      });
      return;
    }

    const qualityDisabled = this.imgFormat === 'image/png' || this.imgFormat === 'ico' || this.imgFormat === 'pdf';
    const targetExt =
      this.imgFormat === 'image/png'
        ? 'png'
        : this.imgFormat === 'image/jpeg'
          ? 'jpg'
          : this.imgFormat === 'image/webp'
            ? 'webp'
            : this.imgFormat;

    this.stageEl.innerHTML = `
      <div class="bt-split-layout">
        <div class="bt-controls-col">
          <div class="bt-panel-block">
            <div class="bt-block-head">
              <span>Queue (${this.imageQueue.length})</span>
              <button type="button" class="bt-link-btn" id="btImgAddMoreBtn">+ Add Images</button>
            </div>
            <div class="bt-queue-list">
              ${this.imageQueue
                .map(
                  (item) => `
                  <div class="bt-queue-row ${item.id === active.id ? 'is-active' : ''}" data-img-select="${item.id}">
                    <span class="bt-queue-name">${this.escapeHtml(item.name)}</span>
                    <span class="bt-queue-meta">${item.naturalWidth}×${item.naturalHeight} · ${formatFileSize(item.bytes.byteLength)}</span>
                    <button type="button" class="bt-icon-del" data-img-del="${item.id}" aria-label="Remove image">×</button>
                  </div>
                `,
                )
                .join('')}
            </div>
          </div>

          <div class="bt-panel-block">
            <div class="bt-block-head"><span>Export Format &amp; Quality</span></div>
            <div class="bt-field-grid">
              <label class="bt-field">
                <span>Format</span>
                <select id="btImgFormatSel" class="bt-input">
                  <option value="image/webp" ${this.imgFormat === 'image/webp' ? 'selected' : ''}>WebP (.webp)</option>
                  <option value="image/png" ${this.imgFormat === 'image/png' ? 'selected' : ''}>PNG (.png)</option>
                  <option value="image/jpeg" ${this.imgFormat === 'image/jpeg' ? 'selected' : ''}>JPEG (.jpg)</option>
                  <option value="ico" ${this.imgFormat === 'ico' ? 'selected' : ''}>Windows Icon (.ico)</option>
                  <option value="pdf" ${this.imgFormat === 'pdf' ? 'selected' : ''}>PDF Document (.pdf)</option>
                </select>
              </label>
              <label class="bt-field">
                <span>Quality (${Math.round(this.imgQuality * 100)}%)</span>
                <input
                  type="range"
                  id="btImgQualityRange"
                  min="15"
                  max="100"
                  value="${Math.round(this.imgQuality * 100)}"
                  ${qualityDisabled ? 'disabled' : ''}
                />
              </label>
            </div>
          </div>

          <div class="bt-panel-block">
            <div class="bt-block-head">
              <span>Resize &amp; Orientation</span>
              <label class="bt-check-inline">
                <input type="checkbox" id="btImgAspectChk" ${this.imgLockAspect ? 'checked' : ''} />
                <span>Lock ratio</span>
              </label>
            </div>
            <div class="bt-field-grid">
              <label class="bt-field">
                <span>Width (px)</span>
                <input type="number" id="btImgWidthInp" class="bt-input" min="1" max="8192" value="${this.imgWidth}" />
              </label>
              <label class="bt-field">
                <span>Height (px)</span>
                <input type="number" id="btImgHeightInp" class="bt-input" min="1" max="8192" value="${this.imgHeight}" />
              </label>
            </div>
            <div class="bt-btn-row">
              <button type="button" class="bt-mini-btn" data-img-scale="1">100%</button>
              <button type="button" class="bt-mini-btn" data-img-scale="0.75">75%</button>
              <button type="button" class="bt-mini-btn" data-img-scale="0.5">50%</button>
              <button type="button" class="bt-mini-btn" data-img-scale="0.25">25%</button>
            </div>
            <div class="bt-btn-row">
              <button type="button" class="bt-mini-btn" id="btImgRotLeftBtn">Rotate -90°</button>
              <button type="button" class="bt-mini-btn" id="btImgRotRightBtn">Rotate +90°</button>
              <button type="button" class="bt-mini-btn ${this.imgFlipH ? 'is-active' : ''}" id="btImgFlipHBtn">Flip H</button>
              <button type="button" class="bt-mini-btn ${this.imgFlipV ? 'is-active' : ''}" id="btImgFlipVBtn">Flip V</button>
            </div>
            <label class="bt-field">
              <span>Color Filter</span>
              <select id="btImgFilterSel" class="bt-input">
                <option value="none" ${this.imgFilter === 'none' ? 'selected' : ''}>Original</option>
                <option value="grayscale" ${this.imgFilter === 'grayscale' ? 'selected' : ''}>Grayscale</option>
                <option value="sepia" ${this.imgFilter === 'sepia' ? 'selected' : ''}>Sepia</option>
                <option value="contrast" ${this.imgFilter === 'contrast' ? 'selected' : ''}>High Contrast</option>
                <option value="invert" ${this.imgFilter === 'invert' ? 'selected' : ''}>Invert</option>
              </select>
            </label>
          </div>

          <div class="bt-action-stack">
            <button type="button" class="bt-primary-btn" id="btImgDownloadBtn" ${this.imageBusy ? 'disabled' : ''}>${this.imageBusy ? 'Processing...' : `Download ${stripFileExtension(active.name)}.${targetExt}`}</button>
            <div class="bt-btn-row">
              <button type="button" class="bt-ghost-btn" id="btImgCopyB64Btn" ${this.imageBusy ? 'disabled' : ''}>Copy Base64</button>
              <button type="button" class="bt-ghost-btn" id="btImgSendPdfBtn" ${this.imageBusy ? 'disabled' : ''}>Send to PDF</button>
              ${this.imageQueue.length > 1 ? `<button type="button" class="bt-ghost-btn" id="btImgBatchZipBtn" ${this.imageBusy ? 'disabled' : ''}>${this.imageBusy ? 'Packaging...' : 'Batch ZIP'}</button>` : ''}
            </div>
          </div>
        </div>

        <div class="bt-preview-col">
          <div class="bt-preview-head">
            <span>Live Output Preview</span>
            <span class="bt-tabular" id="btImgDeltaLabel">Calculating...</span>
          </div>
          <div class="bt-canvas-frame bt-checker">
            <canvas id="btImgPreviewCanvas"></canvas>
          </div>
        </div>
      </div>
    `;

    this.bindImageStageEvents(active);
    void this.refreshImagePreview(active);
  }

  private bindImageStageEvents(active: ImageQueueItem): void {
    this.stageEl.querySelector('#btImgAddMoreBtn')?.addEventListener('click', () => {
      this.triggerFilePickerForActiveTool();
    });

    this.stageEl.querySelectorAll<HTMLElement>('[data-img-select]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('[data-img-del]')) return;
        const id = row.dataset.imgSelect;
        if (id) {
          this.selectImageItem(id);
          this.render();
        }
      });
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-img-del]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.imgDel;
        const idx = this.imageQueue.findIndex((i) => i.id === id);
        if (idx >= 0) {
          URL.revokeObjectURL(this.imageQueue[idx].bitmapUrl);
          this.imageQueue.splice(idx, 1);
          if (this.activeImageId === id) {
            this.activeImageId = this.imageQueue[0]?.id ?? null;
            if (this.activeImageId) this.selectImageItem(this.activeImageId);
          }
          this.render();
        }
      });
    });

    const formatSel = this.stageEl.querySelector<HTMLSelectElement>('#btImgFormatSel');
    formatSel?.addEventListener('change', () => {
      this.imgFormat = formatSel.value as ImageFormat;
      this.render();
    });

    const qualRange = this.stageEl.querySelector<HTMLInputElement>('#btImgQualityRange');
    qualRange?.addEventListener('input', () => {
      this.imgQuality = Number(qualRange.value) / 100;
      const lbl = qualRange.previousElementSibling;
      if (lbl) lbl.textContent = `Quality (${qualRange.value}%)`;
      void this.refreshImagePreview(active);
    });

    const lockChk = this.stageEl.querySelector<HTMLInputElement>('#btImgAspectChk');
    lockChk?.addEventListener('change', () => {
      this.imgLockAspect = lockChk.checked;
    });

    const wInp = this.stageEl.querySelector<HTMLInputElement>('#btImgWidthInp');
    const hInp = this.stageEl.querySelector<HTMLInputElement>('#btImgHeightInp');
    wInp?.addEventListener('change', () => {
      const nextW = Math.max(1, Math.min(8192, Math.round(Number(wInp.value) || active.naturalWidth)));
      this.imgWidth = nextW;
      if (this.imgLockAspect && active.naturalWidth > 0) {
        this.imgHeight = Math.max(1, Math.round((nextW * active.naturalHeight) / active.naturalWidth));
        if (hInp) hInp.value = String(this.imgHeight);
      }
      void this.refreshImagePreview(active);
    });
    hInp?.addEventListener('change', () => {
      const nextH = Math.max(1, Math.min(8192, Math.round(Number(hInp.value) || active.naturalHeight)));
      this.imgHeight = nextH;
      if (this.imgLockAspect && active.naturalHeight > 0) {
        this.imgWidth = Math.max(1, Math.round((nextH * active.naturalWidth) / active.naturalHeight));
        if (wInp) wInp.value = String(this.imgWidth);
      }
      void this.refreshImagePreview(active);
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-img-scale]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const factor = Number(btn.dataset.imgScale || 1);
        this.imgWidth = Math.max(1, Math.round(active.naturalWidth * factor));
        this.imgHeight = Math.max(1, Math.round(active.naturalHeight * factor));
        this.render();
      });
    });

    this.stageEl.querySelector('#btImgRotLeftBtn')?.addEventListener('click', () => {
      this.imgRotation = (this.imgRotation + 270) % 360;
      void this.refreshImagePreview(active);
    });
    this.stageEl.querySelector('#btImgRotRightBtn')?.addEventListener('click', () => {
      this.imgRotation = (this.imgRotation + 90) % 360;
      void this.refreshImagePreview(active);
    });
    this.stageEl.querySelector('#btImgFlipHBtn')?.addEventListener('click', () => {
      this.imgFlipH = !this.imgFlipH;
      this.render();
    });
    this.stageEl.querySelector('#btImgFlipVBtn')?.addEventListener('click', () => {
      this.imgFlipV = !this.imgFlipV;
      this.render();
    });

    const filterSel = this.stageEl.querySelector<HTMLSelectElement>('#btImgFilterSel');
    filterSel?.addEventListener('change', () => {
      this.imgFilter = filterSel.value as ImageFilter;
      void this.refreshImagePreview(active);
    });

    this.stageEl.querySelector('#btImgDownloadBtn')?.addEventListener('click', () => {
      void this.exportSingleImage(active);
    });

    this.stageEl.querySelector('#btImgCopyB64Btn')?.addEventListener('click', () => {
      void this.copyImageBase64(active);
    });

    this.stageEl.querySelector('#btImgSendPdfBtn')?.addEventListener('click', () => {
      this.pdfImgToPdfQueue.push(active);
      this.pdfToolMode = 'img2pdf';
      this.setActiveTool('pdf-tools', true);
      this.setStatus(`Added ${active.name} to PDF Toolkit (Images -> PDF).`, 'ok');
    });

    this.stageEl.querySelector('#btImgBatchZipBtn')?.addEventListener('click', () => {
      void this.batchExportImagesZip();
    });
  }

  private async renderImageToCanvas(
    item: ImageQueueItem,
    targetWidth: number,
    targetHeight: number,
  ): Promise<HTMLCanvasElement> {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed.'));
      el.src = item.bitmapUrl;
    });

    const swapDims = this.imgRotation === 90 || this.imgRotation === 270;
    const cw = swapDims ? targetHeight : targetWidth;
    const ch = swapDims ? targetWidth : targetHeight;

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, cw);
    canvas.height = Math.max(1, ch);
    const ctx = canvas.getContext('2d')!;

    if (this.imgFormat === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    const filterCss: Record<ImageFilter, string> = {
      none: 'none',
      grayscale: 'grayscale(100%)',
      sepia: 'sepia(88%)',
      contrast: 'contrast(138%) saturate(112%)',
      invert: 'invert(100%)',
    };
    ctx.filter = filterCss[this.imgFilter];

    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((this.imgRotation * Math.PI) / 180);
    ctx.scale(this.imgFlipH ? -1 : 1, this.imgFlipV ? -1 : 1);
    ctx.drawImage(img, -targetWidth / 2, -targetHeight / 2, targetWidth, targetHeight);
    ctx.restore();

    return canvas;
  }

  private canvasToBytes(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        async (blob) => {
          if (!blob) {
            reject(new Error(`Browser could not encode ${mime}.`));
            return;
          }
          resolve(new Uint8Array(await blob.arrayBuffer()));
        },
        mime,
        quality,
      );
    });
  }

  private async encodeImageItemOutput(
    item: ImageQueueItem,
    width: number,
    height: number,
  ): Promise<{ bytes: Uint8Array; ext: string; mime: string }> {
    const canvas = await this.renderImageToCanvas(item, width, height);

    if (this.imgFormat === 'ico') {
      const sizes = [16, 32, 48, 64, 256];
      const frames: Array<{ width: number; height: number; pngBytes: Uint8Array }> = [];
      for (const sz of sizes) {
        const iconCanvas = document.createElement('canvas');
        iconCanvas.width = sz;
        iconCanvas.height = sz;
        const ictx = iconCanvas.getContext('2d')!;
        ictx.drawImage(canvas, 0, 0, sz, sz);
        const pngBytes = await this.canvasToBytes(iconCanvas, 'image/png', 1);
        frames.push({ width: sz, height: sz, pngBytes });
      }
      return { bytes: encodePngsToIco(frames), ext: 'ico', mime: 'image/x-icon' };
    }

    if (this.imgFormat === 'pdf') {
      const pngBytes = await this.canvasToBytes(canvas, 'image/png', 1);
      const pdfBytes = await imagesToPdfBytes([{ bytes: pngBytes, mimeType: 'image/png' }], {
        pageSize: 'fit',
        marginPt: 0,
      });
      return { bytes: pdfBytes, ext: 'pdf', mime: 'application/pdf' };
    }

    const bytes = await this.canvasToBytes(canvas, this.imgFormat, this.imgQuality);
    const ext =
      this.imgFormat === 'image/png' ? 'png' : this.imgFormat === 'image/jpeg' ? 'jpg' : 'webp';
    return { bytes, ext, mime: this.imgFormat };
  }

  private async refreshImagePreview(item: ImageQueueItem): Promise<void> {
    const seq = ++this.imgRenderSeq;
    const canvasEl = this.stageEl.querySelector<HTMLCanvasElement>('#btImgPreviewCanvas');
    const deltaEl = this.stageEl.querySelector<HTMLElement>('#btImgDeltaLabel');
    if (!canvasEl) return;

    try {
      const rendered = await this.renderImageToCanvas(item, this.imgWidth, this.imgHeight);
      if (seq !== this.imgRenderSeq || this.destroyed) return;

      canvasEl.width = rendered.width;
      canvasEl.height = rendered.height;
      canvasEl.getContext('2d')?.drawImage(rendered, 0, 0);

      const encoded = await this.encodeImageItemOutput(item, this.imgWidth, this.imgHeight);
      if (seq !== this.imgRenderSeq || this.destroyed) return;

      this.imgPreviewBytesLen = encoded.bytes.byteLength;
      if (deltaEl) {
        deltaEl.textContent = computeSavingsLabel(item.bytes.byteLength, this.imgPreviewBytesLen);
      }
    } catch (err) {
      if (deltaEl) {
        deltaEl.textContent = err instanceof Error ? err.message : 'Preview error';
      }
    }
  }

  private async exportSingleImage(item: ImageQueueItem): Promise<void> {
    try {
      this.imageBusy = true;
      this.render();
      this.startProgress('image', 'Converting image', `Encoding ${item.name}...`, 1);
      await this.yieldFrame();
      this.updateProgress({ percent: 55 });
      const out = await this.encodeImageItemOutput(item, this.imgWidth, this.imgHeight);
      const outName = `${stripFileExtension(item.name)}.${out.ext}`;
      this.triggerDownload(outName, out.bytes, out.mime);
      const summary = `${outName} (${computeSavingsLabel(item.bytes.byteLength, out.bytes.byteLength)})`;
      this.appendConversionLog({
        suite: 'image',
        operation: 'Image Convert',
        sourceName: item.name,
        targetFormat: out.ext.toUpperCase(),
        inputBytes: item.bytes.byteLength,
        outputBytes: out.bytes.byteLength,
        itemCount: 1,
        status: 'success',
        detail: `${this.imgWidth}x${this.imgHeight} (${computeSavingsLabel(item.bytes.byteLength, out.bytes.byteLength)})`,
      });
      this.finishProgressSuccess('image', 'Image converted', summary);
      this.setStatus(`Exported ${summary}`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appendConversionLog({
        suite: 'image',
        operation: 'Image Convert',
        sourceName: item.name,
        targetFormat: this.imgFormat === 'ico' ? 'ICO' : this.imgFormat === 'pdf' ? 'PDF' : 'IMG',
        inputBytes: item.bytes.byteLength,
        outputBytes: 0,
        itemCount: 1,
        status: 'error',
        detail: msg,
      });
      this.finishProgressError('image', 'Image export failed', msg);
      this.setStatus(`Image export failed: ${msg}`, 'error');
    } finally {
      this.imageBusy = false;
      this.render();
    }
  }

  private async copyImageBase64(item: ImageQueueItem): Promise<void> {
    try {
      const mime =
        this.imgFormat === 'image/png' || this.imgFormat === 'image/jpeg' || this.imgFormat === 'image/webp'
          ? this.imgFormat
          : 'image/png';
      const canvas = await this.renderImageToCanvas(item, this.imgWidth, this.imgHeight);
      const dataUrl = canvas.toDataURL(mime, this.imgQuality);
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(dataUrl);
        this.setStatus(`Copied Base64 Data URL (${formatFileSize(dataUrl.length)}) to clipboard.`, 'ok');
      } else {
        this.setStatus('Clipboard API unavailable in context.', 'error');
      }
    } catch (err) {
      this.setStatus(
        `Copy failed: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    }
  }

  private async batchExportImagesZip(): Promise<void> {
    try {
      this.imageBusy = true;
      this.render();
      const total = this.imageQueue.length;
      this.startProgress('image', 'Batch converting images', `Preparing ${total} images...`, total);
      this.setStatus(`Converting ${total} images...`, 'neutral');

      const entries: Array<{ path: string; data: Uint8Array }> = [];
      for (let i = 0; i < total; i++) {
        const item = this.imageQueue[i];
        this.updateProgress({
          detail: `Converting ${item.name}...`,
          completedCount: i,
          percent: computeProgressPercent(i, total, 5, 72),
        });
        await this.yieldFrame();
        const w = item.id === this.activeImageId ? this.imgWidth : item.naturalWidth;
        const h = item.id === this.activeImageId ? this.imgHeight : item.naturalHeight;
        const out = await this.encodeImageItemOutput(item, w, h);
        entries.push({
          path: `${stripFileExtension(item.name)}.${out.ext}`,
          data: out.bytes,
        });
        this.updateProgress({
          completedCount: i + 1,
          percent: computeProgressPercent(i + 1, total, 5, 72),
        });
      }

      this.updateProgress({ detail: 'Packaging converted-images.zip...', percent: 75 });
      await this.yieldFrame();
      const zipBytes = await buildZipBytes(entries, 6, (pct, curFile) => {
        this.updateProgress({
          percent: computeProgressPercent(pct, 100, 75, 99),
          detail: curFile ? `Compressing ${curFile}...` : 'Packaging converted-images.zip...',
        });
      });

      this.triggerDownload('converted-images.zip', zipBytes, 'application/zip');
      const totalInputBytes = this.imageQueue.reduce((sum, img) => sum + img.bytes.byteLength, 0);
      const summary = `${entries.length} images bundled into converted-images.zip (${formatFileSize(zipBytes.byteLength)})`;
      this.appendConversionLog({
        suite: 'image',
        operation: 'Image Batch ZIP',
        sourceName: `${entries.length} image(s)`,
        targetFormat: 'ZIP',
        inputBytes: totalInputBytes,
        outputBytes: zipBytes.byteLength,
        itemCount: entries.length,
        status: 'success',
        detail: `Exported ${entries.length} converted image(s) to converted-images.zip`,
      });
      this.finishProgressSuccess('image', 'Images exported', summary);
      this.setStatus(`Exported ${summary}.`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appendConversionLog({
        suite: 'image',
        operation: 'Image Batch ZIP',
        sourceName: `${this.imageQueue.length} image(s)`,
        targetFormat: 'ZIP',
        inputBytes: this.imageQueue.reduce((sum, img) => sum + img.bytes.byteLength, 0),
        outputBytes: 0,
        itemCount: this.imageQueue.length,
        status: 'error',
        detail: msg,
      });
      this.finishProgressError('image', 'Batch ZIP export failed', msg);
      this.setStatus(`Batch ZIP export failed: ${msg}`, 'error');
    } finally {
      this.imageBusy = false;
      this.render();
    }
  }

  // ==================== 3. ZIP ARCHIVE STUDIO ====================

  private async loadZipArchiveBytes(name: string, bytes: Uint8Array): Promise<void> {
    try {
      this.zipBusy = true;
      this.activeTool = 'zip';
      this.callbacks.onToolRouteChange?.('zip');
      this.startProgress('zip', 'Reading ZIP archive', `Inspecting ${name}...`, 1);
      this.render();
      await this.yieldFrame();

      const inspected = await inspectZipBytes(bytes);
      const JSZip = (await import('jszip')).default;
      const zip = await JSZip.loadAsync(bytes);
      const total = inspected.entries.length;
      this.updateProgress({
        detail: `Unpacking ${total} archive entries...`,
        totalCount: total,
        completedCount: 0,
        percent: 15,
      });

      const fullEntries: ZipEditableEntry[] = [];
      for (let i = 0; i < total; i++) {
        const meta = inspected.entries[i];
        const fileObj = zip.file(meta.path);
        const rawBytes = !meta.dir && fileObj ? await fileObj.async('uint8array') : new Uint8Array(0);
        fullEntries.push({ ...meta, bytes: rawBytes });
        if (i % 8 === 0 || i === total - 1) {
          this.updateProgress({
            completedCount: i + 1,
            percent: computeProgressPercent(i + 1, Math.max(1, total), 15, 96),
            detail: `Loaded ${meta.name}`,
          });
        }
      }
      this.zipArchiveName = name.endsWith('.zip') ? name : `${name}.zip`;
      this.zipEntries = fullEntries;
      this.zipSearchQuery = '';
      this.zipRenamingPath = null;
      this.zipSelectedPaths.clear();

      const fileCount = fullEntries.filter((e) => !e.dir).length;
      const summary = `${this.zipArchiveName} (${fileCount} files · ${formatFileSize(inspected.totalUncompressed)})`;
      this.finishProgressSuccess('zip', 'Archive opened', summary);
      this.setStatus(`Opened ${summary}`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.finishProgressError('zip', `Could not read "${name}"`, msg);
      this.setStatus(`Could not read ZIP archive "${name}": ${msg}`, 'error');
    } finally {
      this.zipBusy = false;
      this.render();
    }
  }

  private async addFilesToZipArchive(files: File[]): Promise<void> {
    let added = 0;
    for (const f of files) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const path = f.name;
      const existingIdx = this.zipEntries.findIndex((e) => e.path === path);
      const entry: ZipEditableEntry = {
        path,
        name: f.name,
        dir: false,
        uncompressedSize: bytes.byteLength,
        compressedSize: bytes.byteLength,
        dateIso: new Date().toISOString(),
        bytes,
      };
      if (existingIdx >= 0) {
        this.zipEntries[existingIdx] = entry;
      } else {
        this.zipEntries.push(entry);
      }
      added++;
    }
    this.activeTool = 'zip';
    this.callbacks.onToolRouteChange?.('zip');
    this.setStatus(`Added ${added} file${added === 1 ? '' : 's'} to ${this.zipArchiveName}.`, 'ok');
    this.render();
  }

  private renderZipStage(): void {
    const q = this.zipSearchQuery.trim().toLowerCase();
    const visible = q
      ? this.zipEntries.filter((e) => e.path.toLowerCase().includes(q))
      : this.zipEntries;
    const totalUncompressed = this.zipEntries.reduce((s, e) => s + e.uncompressedSize, 0);
    const totalCompressed = this.zipEntries.reduce((s, e) => s + e.compressedSize, 0);
    const fileCount = this.zipEntries.filter((e) => !e.dir).length;
    const allVisibleSelected = visible.length > 0 && visible.every((e) => this.zipSelectedPaths.has(e.path));

    this.stageEl.innerHTML = `
      <div class="bt-zip-layout">
        <div class="bt-toolbar-card">
          <div class="bt-toolbar-left">
            <label class="bt-inline-field">
              <span>Archive Name</span>
              <input type="text" id="btZipNameInp" class="bt-input bt-input-sm" value="${this.escapeHtml(this.zipArchiveName)}" />
            </label>
            <label class="bt-inline-field">
              <span>Compression (${this.zipCompression})</span>
              <input type="range" id="btZipLevelRange" min="0" max="9" value="${this.zipCompression}" />
            </label>
            <input
              type="search"
              id="btZipSearchInp"
              class="bt-input bt-input-sm"
              placeholder="Filter entries..."
              value="${this.escapeHtml(this.zipSearchQuery)}"
            />
          </div>
          <div class="bt-toolbar-right">
            <button type="button" class="bt-ghost-btn" id="btZipOpenBtn" ${this.zipBusy ? 'disabled' : ''}>Open .zip</button>
            <button type="button" class="bt-ghost-btn" id="btZipAddFilesBtn" ${this.zipBusy ? 'disabled' : ''}>+ Add Files</button>
            <button type="button" class="bt-ghost-btn" id="btZipNewFolderBtn" ${this.zipBusy ? 'disabled' : ''}>+ Folder</button>
            <button type="button" class="bt-ghost-btn" id="btZipExtractSelBtn" ${this.zipSelectedPaths.size === 0 || this.zipBusy ? 'disabled' : ''}>${this.zipBusy ? 'Working...' : `Extract Selected (${this.zipSelectedPaths.size})`}</button>
            <button type="button" class="bt-primary-btn" id="btZipBuildBtn" ${this.zipEntries.length === 0 || this.zipBusy ? 'disabled' : ''}>${this.zipBusy ? 'Building...' : 'Download .zip'}</button>
          </div>
        </div>

        ${
          this.zipNewFolderOpen
            ? `
            <form class="bt-inline-bar" id="btZipFolderForm">
              <input type="text" id="btZipFolderInp" class="bt-input" placeholder="Folder path (e.g. docs/notes)" />
              <button type="submit" class="bt-primary-btn">Create Folder</button>
              <button type="button" class="bt-ghost-btn" id="btZipFolderCancel">Cancel</button>
            </form>
          `
            : ''
        }

        <div class="bt-table-meta">
          <span class="bt-tabular">${fileCount} files · ${this.zipEntries.length} total entries · ${this.zipSelectedPaths.size} selected</span>
          <span class="bt-tabular">Uncompressed: ${formatFileSize(totalUncompressed)}${totalCompressed > 0 ? ` · Archive Est: ${formatFileSize(totalCompressed)}` : ''}</span>
        </div>

        ${
          visible.length === 0
            ? `
            <div class="bt-empty-panel">
              <h3>${this.zipEntries.length === 0 ? 'No ZIP Archive Loaded' : 'No Matching Entries'}</h3>
              <p>${this.zipEntries.length === 0 ? 'Open an existing .zip file or click "+ Add Files" / drop files anywhere to build a new compressed archive.' : 'Clear or refine your entry search filter.'}</p>
            </div>
          `
            : `
            <div class="bt-table-wrap">
              <table class="bt-table">
                <thead>
                  <tr>
                    <th class="bt-th-check">
                      <input type="checkbox" id="btZipSelectAll" ${allVisibleSelected ? 'checked' : ''} title="Select all visible entries" />
                    </th>
                    <th>Entry Path</th>
                    <th>Original</th>
                    <th>Compressed</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${visible
                    .map((entry) => {
                      const isSel = this.zipSelectedPaths.has(entry.path);
                      const openableTool = !entry.dir ? detectToolForFilename(entry.name) : 'overview';
                      const canOpenInTool = !entry.dir && openableTool !== 'overview';
                      const isRenaming = this.zipRenamingPath === entry.path;
                      return `
                        <tr>
                          <td class="bt-td-check">
                            <input type="checkbox" data-zip-check="${this.escapeHtml(entry.path)}" ${isSel ? 'checked' : ''} />
                          </td>
                          <td class="bt-td-path">
                            ${
                              isRenaming
                                ? `<form class="bt-rename-form" data-zip-rename-form="${this.escapeHtml(entry.path)}">
                                     <input type="text" class="bt-input bt-input-sm" value="${this.escapeHtml(entry.path)}" />
                                     <button type="submit" class="bt-mini-btn is-active">Save</button>
                                     <button type="button" class="bt-mini-btn" data-zip-rename-cancel>Cancel</button>
                                   </form>`
                                : `<span>${entry.dir ? '📁 ' : ''}${this.escapeHtml(entry.path)}</span>`
                            }
                          </td>
                          <td class="bt-tabular">${entry.dir ? '--' : formatFileSize(entry.uncompressedSize)}</td>
                          <td class="bt-tabular">${entry.dir ? '--' : formatFileSize(entry.compressedSize)}</td>
                          <td class="bt-td-actions">
                            ${canOpenInTool ? `<button type="button" class="bt-mini-btn" data-zip-open="${this.escapeHtml(entry.path)}">Open</button>` : ''}
                            ${!entry.dir ? `<button type="button" class="bt-mini-btn" data-zip-extract="${this.escapeHtml(entry.path)}">Extract</button>` : ''}
                            <button type="button" class="bt-mini-btn" data-zip-rename="${this.escapeHtml(entry.path)}">Rename</button>
                            <button type="button" class="bt-icon-del" data-zip-del="${this.escapeHtml(entry.path)}" aria-label="Remove entry">×</button>
                          </td>
                        </tr>
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>
          `
        }
      </div>
    `;

    this.bindZipStageEvents();
  }

  private bindZipStageEvents(): void {
    const nameInp = this.stageEl.querySelector<HTMLInputElement>('#btZipNameInp');
    nameInp?.addEventListener('change', () => {
      const val = nameInp.value.trim() || 'archive.zip';
      this.zipArchiveName = val.endsWith('.zip') ? val : `${val}.zip`;
    });

    const levelRange = this.stageEl.querySelector<HTMLInputElement>('#btZipLevelRange');
    levelRange?.addEventListener('input', () => {
      this.zipCompression = Number(levelRange.value);
      const lbl = levelRange.previousElementSibling;
      if (lbl) lbl.textContent = `Compression (${this.zipCompression})`;
    });

    const searchInp = this.stageEl.querySelector<HTMLInputElement>('#btZipSearchInp');
    searchInp?.addEventListener('input', () => {
      this.zipSearchQuery = searchInp.value;
      this.render();
      const refocused = this.stageEl.querySelector<HTMLInputElement>('#btZipSearchInp');
      if (refocused) {
        refocused.focus();
        refocused.setSelectionRange(refocused.value.length, refocused.value.length);
      }
    });

    this.stageEl.querySelector('#btZipOpenBtn')?.addEventListener('click', () => {
      this.triggerFilePickerForActiveTool();
    });

    this.stageEl.querySelector('#btZipAddFilesBtn')?.addEventListener('click', () => {
      this.folderAddInputEl.click();
    });

    this.stageEl.querySelector('#btZipNewFolderBtn')?.addEventListener('click', () => {
      this.zipNewFolderOpen = !this.zipNewFolderOpen;
      this.render();
    });

    this.stageEl.querySelector('#btZipFolderCancel')?.addEventListener('click', () => {
      this.zipNewFolderOpen = false;
      this.render();
    });

    this.stageEl.querySelector('#btZipFolderForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = this.stageEl.querySelector<HTMLInputElement>('#btZipFolderInp');
      const raw = (inp?.value ?? '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
      if (!raw) return;
      const folderPath = `${raw}/`;
      if (!this.zipEntries.some((item) => item.path === folderPath)) {
        this.zipEntries.unshift({
          path: folderPath,
          name: raw.split('/').pop() || raw,
          dir: true,
          uncompressedSize: 0,
          compressedSize: 0,
          dateIso: new Date().toISOString(),
          bytes: new Uint8Array(0),
        });
      }
      this.zipNewFolderOpen = false;
      this.setStatus(`Created folder "${folderPath}" in archive.`, 'ok');
      this.render();
    });

    const selectAllChk = this.stageEl.querySelector<HTMLInputElement>('#btZipSelectAll');
    selectAllChk?.addEventListener('change', () => {
      const q = this.zipSearchQuery.trim().toLowerCase();
      const visible = q ? this.zipEntries.filter((e) => e.path.toLowerCase().includes(q)) : this.zipEntries;
      if (selectAllChk.checked) {
        for (const e of visible) this.zipSelectedPaths.add(e.path);
      } else {
        for (const e of visible) this.zipSelectedPaths.delete(e.path);
      }
      this.render();
    });

    this.stageEl.querySelectorAll<HTMLInputElement>('[data-zip-check]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const path = chk.dataset.zipCheck;
        if (!path) return;
        if (chk.checked) this.zipSelectedPaths.add(path);
        else this.zipSelectedPaths.delete(path);
        this.render();
      });
    });

    this.stageEl.querySelector('#btZipExtractSelBtn')?.addEventListener('click', () => {
      void this.batchExtractSelectedZipEntries();
    });

    this.stageEl.querySelector('#btZipBuildBtn')?.addEventListener('click', () => {
      void this.downloadBuiltZip();
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-zip-extract]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = this.zipEntries.find((e) => e.path === btn.dataset.zipExtract);
        if (!entry || entry.dir) return;
        void (async () => {
          this.startProgress('zip', 'Extracting entry', entry.name, 1);
          await this.yieldFrame();
          this.updateProgress({ completedCount: 1, percent: 80 });
          this.triggerDownload(entry.name, entry.bytes, 'application/octet-stream');
          const summary = `${entry.name} (${formatFileSize(entry.bytes.byteLength)})`;
          this.appendConversionLog({
            suite: 'zip',
            operation: 'ZIP Extract Entry',
            sourceName: this.zipArchiveName,
            targetFormat: (getFileExtension(entry.name) || 'FILE').toUpperCase(),
            inputBytes: entry.compressedSize || entry.bytes.byteLength,
            outputBytes: entry.bytes.byteLength,
            itemCount: 1,
            status: 'success',
            detail: `Extracted ${entry.path}`,
          });
          this.finishProgressSuccess('zip', 'Entry extracted', summary);
          this.setStatus(`Extracted ${summary}.`, 'ok');
          this.render();
        })();
      });
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-zip-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = this.zipEntries.find((e) => e.path === btn.dataset.zipOpen);
        if (!entry || entry.dir) return;
        void this.openSingleNamedBytes(entry.name, entry.bytes);
      });
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-zip-rename]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.zipRenamingPath = btn.dataset.zipRename ?? null;
        this.render();
      });
    });

    this.stageEl.querySelectorAll('[data-zip-rename-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.zipRenamingPath = null;
        this.render();
      });
    });

    this.stageEl.querySelectorAll<HTMLFormElement>('[data-zip-rename-form]').forEach((form) => {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const oldPath = form.dataset.zipRenameForm;
        const inp = form.querySelector<HTMLInputElement>('input');
        const nextPath = (inp?.value ?? '').trim().replace(/^\/+/, '');
        if (!oldPath || !nextPath) return;
        const target = this.zipEntries.find((entry) => entry.path === oldPath);
        if (target) {
          target.path = target.dir && !nextPath.endsWith('/') ? `${nextPath}/` : nextPath;
          const parts = target.path.replace(/\/$/, '').split('/');
          target.name = parts[parts.length - 1] || target.path;
        }
        this.zipRenamingPath = null;
        this.setStatus(`Renamed entry to ${nextPath}.`, 'ok');
        this.render();
      });
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-zip-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const path = btn.dataset.zipDel;
        if (path) {
          this.zipEntries = this.zipEntries.filter((e) => e.path !== path);
          this.zipSelectedPaths.delete(path);
          this.setStatus(`Removed ${path} from archive.`, 'neutral');
          this.render();
        }
      });
    });
  }

  private async batchExtractSelectedZipEntries(): Promise<void> {
    try {
      const selectedEntries = this.zipEntries.filter((e) => this.zipSelectedPaths.has(e.path) && !e.dir);
      if (selectedEntries.length === 0) {
        this.setStatus('Select at least one file entry to batch extract.', 'error');
        return;
      }

      this.zipBusy = true;
      this.render();

      if (selectedEntries.length === 1) {
        const item = selectedEntries[0];
        this.startProgress('zip', 'Extracting entry', item.name, 1);
        await this.yieldFrame();
        this.updateProgress({ completedCount: 1, percent: 85 });
        this.triggerDownload(item.name, item.bytes, 'application/octet-stream');
        const summary = `${item.name} (${formatFileSize(item.bytes.byteLength)})`;
        this.appendConversionLog({
          suite: 'zip',
          operation: 'ZIP Extract Entry',
          sourceName: this.zipArchiveName,
          targetFormat: (getFileExtension(item.name) || 'FILE').toUpperCase(),
          inputBytes: item.compressedSize || item.bytes.byteLength,
          outputBytes: item.bytes.byteLength,
          itemCount: 1,
          status: 'success',
          detail: `Extracted ${item.path}`,
        });
        this.finishProgressSuccess('zip', 'Extraction complete', summary);
        this.setStatus(`Extracted ${summary}.`, 'ok');
        return;
      }

      const total = selectedEntries.length;
      const archiveBase = stripFileExtension(this.zipArchiveName);
      this.startProgress('zip', 'Batch extracting archive entries', `Preparing ${total} files...`, total);

      const stagedEntries: Array<{ path: string; data: Uint8Array }> = [];
      for (let i = 0; i < total; i++) {
        const entry = selectedEntries[i];
        stagedEntries.push({ path: entry.path, data: entry.bytes });
        this.updateProgress({
          completedCount: i + 1,
          percent: computeProgressPercent(i + 1, total, 8, 46),
          detail: `Staging ${entry.path}...`,
        });
        if (i % 4 === 0 || i === total - 1) {
          await this.yieldFrame();
        }
      }

      this.updateProgress({
        detail: `Packaging ${archiveBase}-extracted.zip...`,
        percent: 48,
      });
      await this.yieldFrame();

      const outZipBytes = await buildZipBytes(stagedEntries, 6, (pct, curFile) => {
        this.updateProgress({
          percent: computeProgressPercent(pct, 100, 48, 99),
          detail: curFile ? `Compressing ${curFile}...` : `Packaging ${archiveBase}-extracted.zip...`,
        });
      });

      this.triggerDownload(`${archiveBase}-extracted.zip`, outZipBytes, 'application/zip');
      const selectedInputBytes = selectedEntries.reduce((sum, e) => sum + e.bytes.byteLength, 0);
      const summary = `${total} items extracted to ${archiveBase}-extracted.zip (${formatFileSize(outZipBytes.byteLength)})`;
      this.appendConversionLog({
        suite: 'zip',
        operation: 'ZIP Batch Extract',
        sourceName: this.zipArchiveName,
        targetFormat: 'ZIP',
        inputBytes: selectedInputBytes,
        outputBytes: outZipBytes.byteLength,
        itemCount: total,
        status: 'success',
        detail: `Extracted ${total} entries into ${archiveBase}-extracted.zip`,
      });
      this.finishProgressSuccess('zip', 'Batch extraction complete', summary);
      this.setStatus(`Batch extracted ${summary}.`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appendConversionLog({
        suite: 'zip',
        operation: 'ZIP Batch Extract',
        sourceName: this.zipArchiveName,
        targetFormat: 'ZIP',
        inputBytes: 0,
        outputBytes: 0,
        itemCount: Math.max(1, this.zipSelectedPaths.size),
        status: 'error',
        detail: msg,
      });
      this.finishProgressError('zip', 'Batch extraction failed', msg);
      this.setStatus(`Batch extraction failed: ${msg}`, 'error');
    } finally {
      this.zipBusy = false;
      this.render();
    }
  }

  private async downloadBuiltZip(): Promise<void> {
    try {
      this.zipBusy = true;
      this.render();
      const total = this.zipEntries.length;
      this.startProgress('zip', 'Building ZIP archive', `Compressing ${total} entries...`, total);
      await this.yieldFrame();

      const outBytes = await buildZipBytes(
        this.zipEntries.map((e) => ({ path: e.path, data: e.bytes, dir: e.dir })),
        this.zipCompression,
        (pct, curFile) => {
          this.updateProgress({
            percent: computeProgressPercent(pct, 100, 10, 99),
            completedCount: Math.round((pct / 100) * total),
            detail: curFile ? `Compressing ${curFile}...` : `Building ${this.zipArchiveName}...`,
          });
        },
      );

      this.triggerDownload(this.zipArchiveName, outBytes, 'application/zip');
      const rawTotal = this.zipEntries.reduce((s, e) => s + e.uncompressedSize, 0);
      const summary = `${this.zipArchiveName} (${computeSavingsLabel(rawTotal, outBytes.byteLength)})`;
      this.appendConversionLog({
        suite: 'zip',
        operation: 'Build ZIP',
        sourceName: this.zipArchiveName,
        targetFormat: 'ZIP',
        inputBytes: rawTotal,
        outputBytes: outBytes.byteLength,
        itemCount: Math.max(1, total),
        status: 'success',
        detail: `Level ${this.zipCompression} (${computeSavingsLabel(rawTotal, outBytes.byteLength)})`,
      });
      this.finishProgressSuccess('zip', 'ZIP archive built', summary);
      this.setStatus(`Built ${summary}`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appendConversionLog({
        suite: 'zip',
        operation: 'Build ZIP',
        sourceName: this.zipArchiveName,
        targetFormat: 'ZIP',
        inputBytes: this.zipEntries.reduce((s, e) => s + e.uncompressedSize, 0),
        outputBytes: 0,
        itemCount: Math.max(1, this.zipEntries.length),
        status: 'error',
        detail: msg,
      });
      this.finishProgressError('zip', 'Failed to build ZIP', msg);
      this.setStatus(`Failed to build ZIP: ${msg}`, 'error');
    } finally {
      this.zipBusy = false;
      this.render();
    }
  }

  // ==================== 4. PDF TOOLKIT ====================

  private async addFilesToPdfMerge(files: File[]): Promise<void> {
    const { PDFDocument } = await loadPdfLib();
    let added = 0;
    for (const f of files) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
        this.pdfMergeQueue.push({
          id: `pdfm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: f.name,
          bytes,
          pageCount: doc.getPageCount(),
        });
        added++;
      } catch (err) {
        this.setStatus(
          `Could not load PDF "${f.name}": ${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    }
    this.activeTool = 'pdf-tools';
    this.callbacks.onToolRouteChange?.('pdf-tools');
    if (added > 0) {
      this.setStatus(`Added ${added} PDF${added === 1 ? '' : 's'} to Merge queue.`, 'ok');
    }
    this.render();
  }

  private async loadPdfIntoToolkitSingle(name: string, bytes: Uint8Array, switchTab: boolean): Promise<void> {
    try {
      const { PDFDocument } = await loadPdfLib();
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const item: PdfQueueItem = {
        id: `pdfs-${Date.now().toString(36)}`,
        name,
        bytes,
        pageCount: doc.getPageCount(),
      };
      this.pdfSingleItem = item;
      if (this.pdfWatermarkQueue.length === 0) {
        this.pdfWatermarkQueue = [item];
        this.pdfWatermarkSelectedId = item.id;
      } else if (!this.pdfWatermarkSelectedId) {
        this.pdfWatermarkSelectedId = this.pdfWatermarkQueue[0].id;
      }
      this.pdfWatermarkPreviewPage = 1;
      this.pdfWmBaseCacheKey = '';
      this.pdfWmPreviewRemovalStats = null;
      this.pdfPageRangeSpec = doc.getPageCount() > 1 ? `1-${Math.min(3, doc.getPageCount())}` : '1';
      this.pdfMetaTitle = doc.getTitle() ?? '';
      this.pdfMetaAuthor = doc.getAuthor() ?? '';
      this.pdfOrgPages = Array.from({ length: doc.getPageCount() }, (_, idx) => ({
        id: `orgp-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        originalIndex: idx,
        rotationDelta: 0,
        selected: false,
      }));
      this.pdfOrgLastOutput = null;
      if (switchTab) {
        this.activeTool = 'pdf-tools';
        this.callbacks.onToolRouteChange?.('pdf-tools');
        this.setStatus(`Loaded ${name} (${doc.getPageCount()} pages) in PDF Toolkit.`, 'ok');
        this.render();
      }
    } catch (err) {
      if (switchTab) {
        this.setStatus(
          `Invalid PDF "${name}": ${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
        this.render();
      }
    }
  }

  private async addFilesToPdfWatermarkQueue(files: File[]): Promise<void> {
    const { PDFDocument } = await loadPdfLib();
    let added = 0;
    let firstAddedId: string | null = null;
    for (const f of files) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const item: PdfQueueItem = {
          id: `pdfw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: f.name,
          bytes,
          pageCount: doc.getPageCount(),
        };
        this.pdfWatermarkQueue.push(item);
        if (!firstAddedId) firstAddedId = item.id;
        if (!this.pdfSingleItem) {
          this.pdfSingleItem = item;
          this.pdfMetaTitle = doc.getTitle() ?? '';
          this.pdfMetaAuthor = doc.getAuthor() ?? '';
        }
        added++;
      } catch (err) {
        this.setStatus(
          `Could not load PDF "${f.name}": ${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    }
    if (firstAddedId && !this.pdfWatermarkSelectedId) {
      this.pdfWatermarkSelectedId = firstAddedId;
      this.pdfWatermarkPreviewPage = 1;
      this.pdfWmBaseCacheKey = '';
      this.pdfWmPreviewRemovalStats = null;
    }
    this.activeTool = 'pdf-tools';
    this.pdfToolMode = 'watermark';
    this.callbacks.onToolRouteChange?.('pdf-tools');
    if (added > 0) {
      this.setStatus(`Added ${added} PDF${added === 1 ? '' : 's'} to Watermark queue.`, 'ok');
    }
    this.render();
  }

  private async setWatermarkImageFile(file: File): Promise<void> {
    try {
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      const ext = getFileExtension(file.name);
      let finalBytes: Uint8Array = rawBytes;
      let finalMime: 'image/png' | 'image/jpeg' = 'image/png';

      if (ext === 'jpg' || ext === 'jpeg' || file.type === 'image/jpeg') {
        finalMime = 'image/jpeg';
      } else if (ext === 'png' || file.type === 'image/png') {
        finalMime = 'image/png';
      } else {
        // Normalize WebP, SVG, GIF, BMP, AVIF into PNG bytes for pdf-lib
        const blob = new Blob([new Uint8Array(rawBytes)], { type: file.type || 'image/png' });
        const url = URL.createObjectURL(blob);
        try {
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error('Unsupported watermark image format.'));
            el.src = url;
          });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, img.naturalWidth || 256);
          canvas.height = Math.max(1, img.naturalHeight || 256);
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Canvas unavailable.');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          finalBytes = await this.canvasToBytes(canvas, 'image/png', 1);
          finalMime = 'image/png';
        } finally {
          URL.revokeObjectURL(url);
        }
      }

      if (this.pdfWatermarkImageUrl) {
        URL.revokeObjectURL(this.pdfWatermarkImageUrl);
      }
      const previewUrl = URL.createObjectURL(new Blob([new Uint8Array(finalBytes)], { type: finalMime }));
      const loadedImg = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to decode watermark image.'));
        el.src = previewUrl;
      });

      this.pdfWatermarkImageName = file.name;
      this.pdfWatermarkImageBytes = finalBytes;
      this.pdfWatermarkImageMime = finalMime;
      this.pdfWatermarkImageUrl = previewUrl;
      this.pdfWatermarkImageBitmap = loadedImg;
      if (this.pdfWatermarkMode === 'text') {
        this.pdfWatermarkMode = 'both';
      }
      this.setStatus(`Loaded watermark image "${file.name}".`, 'ok');
      this.render();
    } catch (err) {
      this.setStatus(
        `Watermark image error: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    }
  }

  private getWatermarkTargetPdfs(): PdfQueueItem[] {
    if (this.pdfWatermarkQueue.length > 0) return this.pdfWatermarkQueue;
    if (this.pdfSingleItem) return [this.pdfSingleItem];
    return [];
  }

  private getProtectTargetPdfs(): PdfQueueItem[] {
    if (this.pdfProtectQueue.length > 0) return this.pdfProtectQueue;
    if (this.pdfSingleItem) return [this.pdfSingleItem];
    return [];
  }

  private getPdfSecurityOptions(): PdfSecurityOptions {
    return {
      enabled: this.pdfSecEnabled,
      userPassword: this.pdfSecUserPassword,
      ownerPassword: this.pdfSecOwnerPassword,
      allowPrinting: this.pdfSecAllowPrinting,
      allowHighQualityPrint: this.pdfSecAllowPrinting,
      allowCopying: this.pdfSecAllowCopying,
      allowModifying: this.pdfSecAllowModifying,
    };
  }

  private async maybeProtectPdfBytes(
    bytes: Uint8Array,
    forceWhenUnrestricted = false,
  ): Promise<{ bytes: Uint8Array; encrypted: boolean }> {
    const opts = this.getPdfSecurityOptions();
    if (!opts.enabled) {
      return { bytes, encrypted: false };
    }
    if (!hasEffectivePdfProtection(opts) && !forceWhenUnrestricted) {
      return { bytes, encrypted: false };
    }
    const res = await encryptPdfBytes(bytes, opts);
    return { bytes: res.bytes, encrypted: res.applied };
  }

  private async addFilesToPdfProtectQueue(files: File[]): Promise<void> {
    const { PDFDocument } = await loadPdfLib();
    let added = 0;
    for (const f of files) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const item: PdfQueueItem = {
          id: `pdfp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: f.name,
          bytes,
          pageCount: doc.getPageCount(),
        };
        this.pdfProtectQueue.push(item);
        if (!this.pdfSingleItem) {
          this.pdfSingleItem = item;
        }
        added++;
      } catch (err) {
        this.setStatus(
          `Could not load PDF "${f.name}": ${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    }
    this.activeTool = 'pdf-tools';
    this.pdfToolMode = 'protect';
    this.pdfSecEnabled = true;
    this.callbacks.onToolRouteChange?.('pdf-tools');
    if (added > 0) {
      this.setStatus(`Added ${added} PDF${added === 1 ? '' : 's'} to Protection queue.`, 'ok');
    }
    this.render();
  }

  private getActiveWatermarkPreviewPdf(): PdfQueueItem | null {
    const targets = this.getWatermarkTargetPdfs();
    if (targets.length === 0) return null;
    if (this.pdfWatermarkSelectedId) {
      const found = targets.find((p) => p.id === this.pdfWatermarkSelectedId);
      if (found) return found;
    }
    return targets[0];
  }

  private async addImagesToPdfImgQueue(files: File[]): Promise<void> {
    let added = 0;
    for (const f of files) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const item = await this.createImageItemFromBytes(f.name, bytes, f.type || this.guessImageMime(f.name));
        this.pdfImgToPdfQueue.push(item);
        added++;
      } catch {
        // skip broken file
      }
    }
    this.activeTool = 'pdf-tools';
    this.pdfToolMode = 'img2pdf';
    this.callbacks.onToolRouteChange?.('pdf-tools');
    if (added > 0) {
      this.setStatus(`Queued ${added} image${added === 1 ? '' : 's'} for PDF creation.`, 'ok');
    }
    this.render();
  }

  private renderPdfSecurityPanel(compactTitle = 'Export Security & Permissions'): string {
    const opts = this.getPdfSecurityOptions();
    const summaryText = describePdfSecuritySummary(opts);
    const inputType = this.pdfSecShowPasswords ? 'text' : 'password';
    const isProtectTab = this.pdfToolMode === 'protect';
    const expanded = isProtectTab || this.pdfSecEnabled;

    return `
      <div class="bt-panel-block bt-sec-panel ${this.pdfSecEnabled ? 'is-armed' : ''}">
        <div class="bt-block-head">
          <span>${this.escapeHtml(compactTitle)}</span>
          <span class="bt-sec-summary bt-tabular" id="btPdfSecSummary">${this.escapeHtml(summaryText)}</span>
        </div>
        ${
          isProtectTab
            ? ''
            : `
              <label class="bt-check-inline">
                <input type="checkbox" id="btPdfSecEnabledChk" ${this.pdfSecEnabled ? 'checked' : ''} />
                <span>Protect exported PDFs with password &amp; permission restrictions (128-bit RC4)</span>
              </label>
            `
        }
        ${
          expanded
            ? `
              <div class="bt-field-grid">
                <label class="bt-field">
                  <span class="bt-sec-pw-head">
                    <span>Open Password (User)</span>
                    <button type="button" class="bt-link-btn" id="btPdfSecTogglePwBtn">${this.pdfSecShowPasswords ? 'Hide' : 'Show'}</button>
                  </span>
                  <input
                    type="${inputType}"
                    id="btPdfSecUserPwInp"
                    class="bt-input"
                    autocomplete="new-password"
                    value="${this.escapeHtml(this.pdfSecUserPassword)}"
                    placeholder="Optional (prompts to open PDF)"
                  />
                </label>
                <label class="bt-field">
                  <span>Permissions Password (Owner)</span>
                  <input
                    type="${inputType}"
                    id="btPdfSecOwnerPwInp"
                    class="bt-input"
                    autocomplete="new-password"
                    value="${this.escapeHtml(this.pdfSecOwnerPassword)}"
                    placeholder="Optional (auto-generated if blank)"
                  />
                </label>
              </div>
              <div class="bt-sec-perm-row">
                <label class="bt-check-inline">
                  <input type="checkbox" id="btPdfSecAllowPrintChk" ${this.pdfSecAllowPrinting ? 'checked' : ''} />
                  <span>Allow printing</span>
                </label>
                <label class="bt-check-inline">
                  <input type="checkbox" id="btPdfSecAllowCopyChk" ${this.pdfSecAllowCopying ? 'checked' : ''} />
                  <span>Allow copying text &amp; graphics</span>
                </label>
                <label class="bt-check-inline">
                  <input type="checkbox" id="btPdfSecAllowModifyChk" ${this.pdfSecAllowModifying ? 'checked' : ''} />
                  <span>Allow editing &amp; annotations</span>
                </label>
              </div>
            `
            : ''
        }
      </div>
    `;
  }

  private renderPdfToolkitStage(): void {
    const subTabs: Array<{ id: PdfToolMode; label: string }> = [
      { id: 'merge', label: 'Merge PDFs' },
      { id: 'split', label: 'Split / Extract' },
      { id: 'rotate', label: 'Rotate Pages' },
      { id: 'img2pdf', label: 'Images -> PDF' },
      { id: 'pdf2img', label: 'PDF -> Images' },
      { id: 'watermark', label: 'Watermark & Meta' },
      { id: 'protect', label: 'Protect / Restrict' },
      { id: 'organize', label: 'Organize & Rotate' },
    ];

    let bodyHtml = '';
    if (this.pdfToolMode === 'merge') {
      const totalPages = this.pdfMergeQueue.reduce((s, p) => s + p.pageCount, 0);
      bodyHtml = `
        <div class="bt-panel-block">
          <div class="bt-block-head">
            <span>Merge Queue (${this.pdfMergeQueue.length} files · ${totalPages} pages)</span>
            <button type="button" class="bt-ghost-btn" id="btPdfAddMergeBtn">+ Add PDFs</button>
          </div>
          ${
            this.pdfMergeQueue.length === 0
              ? '<p class="bt-muted-copy">Add two or more PDFs, reorder them below, and combine into one PDF document.</p>'
              : `<div class="bt-queue-list">
                  ${this.pdfMergeQueue
                    .map(
                      (p, idx) => `
                    <div class="bt-queue-row">
                      <span class="bt-queue-name">${idx + 1}. ${this.escapeHtml(p.name)}</span>
                      <span class="bt-queue-meta">${p.pageCount} pages · ${formatFileSize(p.bytes.byteLength)}</span>
                      <div class="bt-row-btns">
                        <button type="button" class="bt-mini-btn" data-merge-up="${idx}" ${idx === 0 ? 'disabled' : ''}>Up</button>
                        <button type="button" class="bt-mini-btn" data-merge-down="${idx}" ${idx === this.pdfMergeQueue.length - 1 ? 'disabled' : ''}>Down</button>
                        <button type="button" class="bt-icon-del" data-merge-del="${idx}" aria-label="Remove PDF">×</button>
                      </div>
                    </div>
                  `,
                    )
                    .join('')}
                </div>`
          }
          <div class="bt-btn-row">
            <button type="button" class="bt-primary-btn" id="btPdfRunMergeBtn" ${this.pdfMergeQueue.length === 0 || this.pdfToolBusy ? 'disabled' : ''}>Merge &amp; Download PDF</button>
          </div>
        </div>
        ${this.renderPdfSecurityPanel()}
      `;
    } else if (this.pdfToolMode === 'img2pdf') {
      bodyHtml = `
        <div class="bt-panel-block">
          <div class="bt-block-head">
            <span>Images -> PDF (${this.pdfImgToPdfQueue.length} images)</span>
            <button type="button" class="bt-ghost-btn" id="btPdfAddImgBtn">+ Add Images</button>
          </div>
          <div class="bt-field-grid">
            <label class="bt-field">
              <span>Page Size</span>
              <select id="btPdfImgSizeSel" class="bt-input">
                <option value="a4" ${this.pdfImgPageSize === 'a4' ? 'selected' : ''}>A4</option>
                <option value="letter" ${this.pdfImgPageSize === 'letter' ? 'selected' : ''}>US Letter</option>
                <option value="fit" ${this.pdfImgPageSize === 'fit' ? 'selected' : ''}>Fit to Image Dimensions</option>
              </select>
            </label>
            <label class="bt-field">
              <span>Page Margin (pt)</span>
              <input type="number" id="btPdfImgMarginInp" class="bt-input" min="0" max="120" value="${this.pdfImgMarginPt}" />
            </label>
          </div>
          ${
            this.pdfImgToPdfQueue.length === 0
              ? '<p class="bt-muted-copy">Add PNG, JPEG, WebP, or SVG images to compile into a multi-page PDF.</p>'
              : `<div class="bt-queue-list">
                  ${this.pdfImgToPdfQueue
                    .map(
                      (img, idx) => `
                    <div class="bt-queue-row">
                      <span class="bt-queue-name">${idx + 1}. ${this.escapeHtml(img.name)}</span>
                      <span class="bt-queue-meta">${img.naturalWidth}×${img.naturalHeight}</span>
                      <div class="bt-row-btns">
                        <button type="button" class="bt-mini-btn" data-i2p-up="${idx}" ${idx === 0 ? 'disabled' : ''}>Up</button>
                        <button type="button" class="bt-mini-btn" data-i2p-down="${idx}" ${idx === this.pdfImgToPdfQueue.length - 1 ? 'disabled' : ''}>Down</button>
                        <button type="button" class="bt-icon-del" data-i2p-del="${idx}" aria-label="Remove image">×</button>
                      </div>
                    </div>
                  `,
                    )
                    .join('')}
                </div>`
          }
          <div class="bt-btn-row">
            <button type="button" class="bt-primary-btn" id="btPdfBuildImgBtn" ${this.pdfImgToPdfQueue.length === 0 || this.pdfToolBusy ? 'disabled' : ''}>Build &amp; Download PDF</button>
          </div>
        </div>
        ${this.renderPdfSecurityPanel()}
      `;
    } else if (this.pdfToolMode === 'watermark') {
      const targets = this.getWatermarkTargetPdfs();
      const activePreview = this.getActiveWatermarkPreviewPdf();
      const isBatch = targets.length > 1;
      const previewPageCount = activePreview?.pageCount ?? 1;
      const clampedPage = Math.max(1, Math.min(previewPageCount, this.pdfWatermarkPreviewPage));
      this.pdfWatermarkPreviewPage = clampedPage;
      const colorPresets = ['#334155', '#dc2626', '#0a916b', '#1d4ed8', '#b45309'];
      const showTextControls = this.pdfWatermarkMode === 'text' || this.pdfWatermarkMode === 'both';
      const showImgControls = this.pdfWatermarkMode === 'image' || this.pdfWatermarkMode === 'both';

      const queueHtml = `
        <div class="bt-panel-block">
          <div class="bt-block-head">
            <span class="bt-tabular">Target PDFs (${targets.length} file${targets.length === 1 ? '' : 's'} queued)</span>
            <div class="bt-row-btns">
              ${activePreview ? '<button type="button" class="bt-ghost-btn" id="btPdfWmOpenInReaderBtn">Open Active in Reader</button>' : ''}
              ${this.pdfWmLastOutput ? '<button type="button" class="bt-ghost-btn" id="btPdfWmPreviewResultBtn">Open Output in Reader</button>' : ''}
              ${targets.length > 0 ? '<button type="button" class="bt-ghost-btn" id="btPdfWmClearQueueBtn">Clear Queue</button>' : ''}
              <button type="button" class="bt-primary-btn" id="btPdfWmAddPdfsBtn">+ Add PDFs</button>
            </div>
          </div>
          ${
            targets.length === 0
              ? '<p class="bt-muted-copy">Add one or more PDF files to preview, apply customizable text/image watermarks, or remove existing watermarks in batch.</p>'
              : `<div class="bt-queue-list">
                  ${targets
                    .map(
                      (p, idx) => `
                    <div class="bt-queue-row ${activePreview?.id === p.id ? 'is-active' : ''}" data-wm-select-pdf="${this.escapeHtml(p.id)}">
                      <span class="bt-queue-name">${idx + 1}. ${this.escapeHtml(p.name)}</span>
                      <span class="bt-queue-meta">${p.pageCount}p · ${formatFileSize(p.bytes.byteLength)}</span>
                      <button type="button" class="bt-icon-del" data-wm-del-pdf="${this.escapeHtml(p.id)}" aria-label="Remove PDF" ${this.pdfToolBusy ? 'disabled' : ''}>×</button>
                    </div>
                  `,
                    )
                    .join('')}
                </div>`
          }
        </div>
      `;

      const actionModeBar = `
        <div class="bt-wm-actionbar">
          <div class="bt-subtabs" role="tablist" aria-label="Watermark operation">
            <button type="button" role="tab" aria-selected="${this.pdfWatermarkActionMode === 'add'}" class="bt-subtab ${this.pdfWatermarkActionMode === 'add' ? 'is-active' : ''}" data-wm-action="add">Add Watermark (Text / Image)</button>
            <button type="button" role="tab" aria-selected="${this.pdfWatermarkActionMode === 'remove'}" class="bt-subtab ${this.pdfWatermarkActionMode === 'remove' ? 'is-active' : ''}" data-wm-action="remove">Remove Watermark</button>
          </div>
          <span class="bt-muted-copy bt-tabular">${isBatch ? `Batch mode: ${targets.length} PDFs -> ZIP bundle` : activePreview ? `Single PDF: ${this.escapeHtml(activePreview.name)}` : 'Sample preview canvas'}</span>
        </div>
      `;

      const addControlsHtml = `
        <div class="bt-panel-block">
          <div class="bt-block-head">
            <span>Watermark Type</span>
          </div>
          <div class="bt-subtabs">
            <button type="button" class="bt-subtab ${this.pdfWatermarkMode === 'text' ? 'is-active' : ''}" data-wm-kind="text">Text</button>
            <button type="button" class="bt-subtab ${this.pdfWatermarkMode === 'image' ? 'is-active' : ''}" data-wm-kind="image">Image / Logo</button>
            <button type="button" class="bt-subtab ${this.pdfWatermarkMode === 'both' ? 'is-active' : ''}" data-wm-kind="both">Text + Image</button>
          </div>
        </div>

        ${
          showTextControls
            ? `
          <div class="bt-panel-block">
            <div class="bt-block-head"><span>Text Watermark</span></div>
            <label class="bt-field">
              <span>Watermark Text</span>
              <input type="text" id="btPdfWmTextInp" class="bt-input" value="${this.escapeHtml(this.pdfWatermarkText)}" placeholder="e.g. CONFIDENTIAL or DRAFT" />
            </label>
            <div class="bt-field-grid">
              <label class="bt-field">
                <span>Font Face</span>
                <select id="btPdfWmFontSel" class="bt-input">
                  <option value="helvetica" ${this.pdfWatermarkFont === 'helvetica' ? 'selected' : ''}>Helvetica Bold</option>
                  <option value="times" ${this.pdfWatermarkFont === 'times' ? 'selected' : ''}>Times Bold</option>
                  <option value="courier" ${this.pdfWatermarkFont === 'courier' ? 'selected' : ''}>Courier Bold</option>
                </select>
              </label>
              <label class="bt-field">
                <span>Size (<span class="bt-tabular" id="btPdfWmSizeVal">${this.pdfWatermarkSize}</span> pt)</span>
                <input type="range" id="btPdfWmSizeRange" min="12" max="96" value="${this.pdfWatermarkSize}" />
              </label>
            </div>
            <div class="bt-wm-color-row">
              <label class="bt-inline-field">
                <span>Color</span>
                <input type="color" id="btPdfWmColorInp" class="bt-wm-color-picker" value="${this.escapeHtml(this.pdfWatermarkColor)}" />
              </label>
              <div class="bt-wm-swatches">
                ${colorPresets
                  .map(
                    (hex) => `
                      <button
                        type="button"
                        class="bt-wm-swatch ${this.pdfWatermarkColor.toLowerCase() === hex ? 'is-active' : ''}"
                        data-wm-color="${hex}"
                        aria-label="Color ${hex}"
                        title="${hex}"
                      ></button>
                    `,
                  )
                  .join('')}
              </div>
            </div>
          </div>
        `
            : ''
        }

        ${
          showImgControls
            ? `
          <div class="bt-panel-block">
            <div class="bt-block-head">
              <span>Image / Stamp Watermark</span>
              <div class="bt-row-btns">
                ${this.pdfWatermarkImageBytes ? '<button type="button" class="bt-mini-btn" id="btPdfWmClearImgBtn">Clear</button>' : ''}
                <button type="button" class="bt-ghost-btn" id="btPdfWmPickImgBtn">${this.pdfWatermarkImageBytes ? 'Change Image' : '+ Choose Image'}</button>
              </div>
            </div>
            ${
              this.pdfWatermarkImageBytes
                ? `
                <div class="bt-wm-img-chip">
                  ${this.pdfWatermarkImageUrl ? `<img src="${this.pdfWatermarkImageUrl}" alt="Watermark preview" class="bt-wm-thumb" />` : ''}
                  <div class="bt-wm-img-meta">
                    <strong>${this.escapeHtml(this.pdfWatermarkImageName)}</strong>
                    <span class="bt-tabular">${formatFileSize(this.pdfWatermarkImageBytes.byteLength)}</span>
                  </div>
                </div>
                <label class="bt-field">
                  <span>Image Scale (<span class="bt-tabular" id="btPdfWmImgScaleVal">${this.pdfWatermarkImageScalePct}</span>% of page width)</span>
                  <input type="range" id="btPdfWmImgScaleRange" min="8" max="85" value="${this.pdfWatermarkImageScalePct}" />
                </label>
              `
                : '<p class="bt-muted-copy">Choose a PNG, JPEG, WebP, or SVG logo/stamp image to overlay onto your PDF pages.</p>'
            }
          </div>
        `
            : ''
        }

        <div class="bt-panel-block">
          <div class="bt-block-head"><span>Placement &amp; Style</span></div>
          <div class="bt-field-grid">
            <label class="bt-field">
              <span>Position</span>
              <select id="btPdfWmPosSel" class="bt-input">
                <option value="diagonal" ${this.pdfWatermarkPosition === 'diagonal' ? 'selected' : ''}>Diagonal Center</option>
                <option value="center" ${this.pdfWatermarkPosition === 'center' ? 'selected' : ''}>Center</option>
                <option value="tiled" ${this.pdfWatermarkPosition === 'tiled' ? 'selected' : ''}>Tiled Grid</option>
                <option value="top-left" ${this.pdfWatermarkPosition === 'top-left' ? 'selected' : ''}>Top Left</option>
                <option value="top-center" ${this.pdfWatermarkPosition === 'top-center' ? 'selected' : ''}>Top Center</option>
                <option value="top-right" ${this.pdfWatermarkPosition === 'top-right' ? 'selected' : ''}>Top Right</option>
                <option value="bottom-left" ${this.pdfWatermarkPosition === 'bottom-left' ? 'selected' : ''}>Bottom Left</option>
                <option value="bottom-center" ${this.pdfWatermarkPosition === 'bottom-center' ? 'selected' : ''}>Bottom Center</option>
                <option value="bottom-right" ${this.pdfWatermarkPosition === 'bottom-right' ? 'selected' : ''}>Bottom Right</option>
              </select>
            </label>
            <label class="bt-field">
              <span>Page Range (blank = all)</span>
              <input type="text" id="btPdfWmPagesInp" class="bt-input" value="${this.escapeHtml(this.pdfWatermarkPageRange)}" placeholder="All pages (e.g. 1-3, 5)" />
            </label>
          </div>
          ${(() => {
            const opacityPct = Math.max(5, Math.min(95, Math.round(this.pdfWatermarkOpacity * 100)));
            const rotPresets = [-45, 0, 32, 45, 90, 180];
            const opPresets = [15, 24, 40, 60, 85];
            return `
              <div class="bt-wm-slider-stack">
                <div class="bt-wm-slider-card">
                  <div class="bt-wm-slider-head">
                    <label for="btPdfWmRotRange">Rotation Angle</label>
                    <div class="bt-wm-num-wrap">
                      <input
                        type="number"
                        id="btPdfWmRotNum"
                        class="bt-wm-num-inp bt-tabular"
                        min="-180"
                        max="180"
                        step="1"
                        value="${this.pdfWatermarkRotation}"
                        aria-label="Watermark rotation angle in degrees"
                      />
                      <span>°</span>
                    </div>
                  </div>
                  <div class="bt-wm-range-wrap">
                    <input
                      type="range"
                      id="btPdfWmRotRange"
                      class="bt-wm-range bt-wm-range-rot"
                      min="-180"
                      max="180"
                      step="1"
                      value="${this.pdfWatermarkRotation}"
                      aria-label="Watermark rotation angle slider"
                    />
                    <div class="bt-wm-range-scale bt-tabular" aria-hidden="true">
                      <span>-180°</span>
                      <span>0°</span>
                      <span>+180°</span>
                    </div>
                  </div>
                  <div class="bt-wm-preset-row" role="group" aria-label="Quick rotation angle presets">
                    ${rotPresets
                      .map(
                        (deg) => `
                          <button
                            type="button"
                            class="bt-mini-btn bt-tabular ${this.pdfWatermarkRotation === deg ? 'is-active' : ''}"
                            data-wm-rot-preset="${deg}"
                          >${deg > 0 ? `+${deg}` : deg}°</button>
                        `,
                      )
                      .join('')}
                  </div>
                </div>

                <div class="bt-wm-slider-card">
                  <div class="bt-wm-slider-head">
                    <label for="btPdfWmOpacity">Opacity</label>
                    <div class="bt-wm-num-wrap">
                      <input
                        type="number"
                        id="btPdfWmOpNum"
                        class="bt-wm-num-inp bt-tabular"
                        min="5"
                        max="95"
                        step="1"
                        value="${opacityPct}"
                        aria-label="Watermark opacity percentage"
                      />
                      <span>%</span>
                    </div>
                  </div>
                  <div class="bt-wm-range-wrap">
                    <input
                      type="range"
                      id="btPdfWmOpacity"
                      class="bt-wm-range bt-wm-range-opacity"
                      min="5"
                      max="95"
                      step="1"
                      value="${opacityPct}"
                      aria-label="Watermark opacity slider"
                    />
                    <div class="bt-wm-range-scale bt-tabular" aria-hidden="true">
                      <span>5% Subtle</span>
                      <span>50%</span>
                      <span>95% Bold</span>
                    </div>
                  </div>
                  <div class="bt-wm-preset-row" role="group" aria-label="Quick opacity presets">
                    ${opPresets
                      .map(
                        (pct) => `
                          <button
                            type="button"
                            class="bt-mini-btn bt-tabular ${opacityPct === pct ? 'is-active' : ''}"
                            data-wm-op-preset="${pct}"
                          >${pct}%</button>
                        `,
                      )
                      .join('')}
                  </div>
                </div>

                ${
                  this.pdfWatermarkPosition === 'tiled'
                    ? `
                      <div class="bt-wm-slider-card">
                        <div class="bt-wm-slider-head">
                          <label for="btPdfWmTileRange">Tile Spacing</label>
                          <span class="bt-wm-readout bt-tabular"><span id="btPdfWmTileVal">${this.pdfWatermarkTileSpacing}</span> pt</span>
                        </div>
                        <input
                          type="range"
                          id="btPdfWmTileRange"
                          class="bt-wm-range"
                          min="110"
                          max="420"
                          step="5"
                          value="${this.pdfWatermarkTileSpacing}"
                          aria-label="Tiled watermark spacing in points"
                        />
                      </div>
                    `
                    : ''
                }
              </div>
            `;
          })()}
        </div>

        <div class="bt-panel-block">
          <div class="bt-block-head"><span>Metadata &amp; Export</span></div>
          <div class="bt-field-grid">
            <label class="bt-field">
              <span>Title Metadata</span>
              <input type="text" id="btPdfMetaTitleInp" class="bt-input" value="${this.escapeHtml(this.pdfMetaTitle)}" />
            </label>
            <label class="bt-field">
              <span>Author Metadata</span>
              <input type="text" id="btPdfMetaAuthorInp" class="bt-input" value="${this.escapeHtml(this.pdfMetaAuthor)}" />
            </label>
          </div>
          <label class="bt-check-inline">
            <input type="checkbox" id="btPdfStripMetaChk" ${this.pdfStripMeta ? 'checked' : ''} />
            <span>Strip existing metadata &amp; re-compress streams</span>
          </label>
          <div class="bt-btn-row">
            <button type="button" class="bt-primary-btn" id="btPdfRunWatermarkBtn" ${targets.length === 0 || this.pdfToolBusy ? 'disabled' : ''}>
              ${this.pdfToolBusy ? 'Processing...' : isBatch ? `Batch Watermark ${targets.length} PDFs (.ZIP)` : 'Apply Watermark & Download PDF'}
            </button>
          </div>
        </div>
      `;

      const removeControlsHtml = `
        <div class="bt-panel-block">
          <div class="bt-block-head"><span>Watermark Detection &amp; Removal</span></div>
          <p class="bt-muted-copy">Strips tagged watermark layers, ISO /Watermark artifacts, watermark Form XObjects, watermark annotations, and optional matching text runs without rasterizing document pages.</p>
          <div class="bt-wm-check-list">
            <label class="bt-check-inline">
              <input type="checkbox" id="btPdfRmTaggedChk" ${this.pdfWmRemoveTagged ? 'checked' : ''} />
              <span>Remove tagged watermark layers &amp; /Watermark artifacts</span>
            </label>
            <label class="bt-check-inline">
              <input type="checkbox" id="btPdfRmAnnotsChk" ${this.pdfWmRemoveAnnots ? 'checked' : ''} />
              <span>Remove PDF /Watermark annotations</span>
            </label>
            <label class="bt-check-inline">
              <input type="checkbox" id="btPdfRmXObjChk" ${this.pdfWmRemoveXObjects ? 'checked' : ''} />
              <span>Remove watermark XObject / Form stamps</span>
            </label>
            <label class="bt-check-inline">
              <input type="checkbox" id="btPdfRmStampsChk" ${this.pdfWmRemoveStamps ? 'checked' : ''} />
              <span>Also remove /Stamp annotations</span>
            </label>
          </div>
          <label class="bt-field">
            <span>Strip Exact/Matching Watermark Text (optional)</span>
            <input type="text" id="btPdfRmTextInp" class="bt-input" value="${this.escapeHtml(this.pdfWmRemoveTextMatch)}" placeholder="e.g. CONFIDENTIAL or DRAFT" />
          </label>
          <div class="bt-btn-row">
            <button type="button" class="bt-primary-btn" id="btPdfRunRemoveWmBtn" ${targets.length === 0 || this.pdfToolBusy ? 'disabled' : ''}>
              ${this.pdfToolBusy ? 'Cleaning...' : isBatch ? `Batch Remove Watermarks (${targets.length} -> .ZIP)` : 'Remove Watermark & Download PDF'}
            </button>
          </div>
        </div>

        ${
          this.pdfWmLastRemovalStats
            ? `
          <div class="bt-panel-block">
            <div class="bt-block-head"><span>Last Removal Report</span></div>
            <div class="bt-wm-stats-grid bt-tabular">
              <div><span>Pages Scanned</span><strong>${this.pdfWmLastRemovalStats.pagesScanned}</strong></div>
              <div><span>Pages Modified</span><strong>${this.pdfWmLastRemovalStats.pagesModified}</strong></div>
              <div><span>Layers Stripped</span><strong>${this.pdfWmLastRemovalStats.markedBlocksRemoved}</strong></div>
              <div><span>Annotations / XObj</span><strong>${this.pdfWmLastRemovalStats.annotationsRemoved + this.pdfWmLastRemovalStats.xObjectsRemoved}</strong></div>
              <div><span>Text Runs Stripped</span><strong>${this.pdfWmLastRemovalStats.textBlocksRemoved}</strong></div>
              <div><span>Total Removed</span><strong>${this.pdfWmLastRemovalStats.totalRemoved}</strong></div>
            </div>
          </div>
        `
            : ''
        }
      `;

      const previewBadgeText =
        this.pdfWatermarkActionMode === 'remove'
          ? this.pdfWmPreviewShowCleaned
            ? this.pdfWmPreviewRemovalStats
              ? `After Removal · ${this.pdfWmPreviewRemovalStats.totalRemoved} watermark element(s) stripped`
              : 'After Removal Preview'
            : 'Original Document'
          : `${this.pdfWatermarkPosition.toUpperCase()} · ${Math.round(this.pdfWatermarkOpacity * 100)}% opacity · ${this.pdfWatermarkRotation}°`;

      bodyHtml = `
        ${queueHtml}
        ${actionModeBar}
        <div class="bt-wm-workspace">
          <div class="bt-wm-controls">
            ${this.pdfWatermarkActionMode === 'add' ? addControlsHtml : removeControlsHtml}
            ${this.renderPdfSecurityPanel()}
          </div>
          <div class="bt-wm-preview">
            <div class="bt-preview-head">
              <span>Live Page Preview</span>
              <div class="bt-row-btns">
                ${
                  this.pdfWatermarkActionMode === 'remove' && activePreview
                    ? `
                    <button type="button" class="bt-mini-btn ${!this.pdfWmPreviewShowCleaned ? 'is-active' : ''}" id="btPdfWmPrevOrigBtn">Original</button>
                    <button type="button" class="bt-mini-btn ${this.pdfWmPreviewShowCleaned ? 'is-active' : ''}" id="btPdfWmPrevCleanBtn">After Removal</button>
                  `
                    : ''
                }
                <button type="button" class="bt-mini-btn" id="btPdfWmPrevPageBtn" ${clampedPage <= 1 ? 'disabled' : ''}>Prev</button>
                <span class="bt-tabular bt-wm-page-label">Page ${clampedPage}/${previewPageCount}</span>
                <button type="button" class="bt-mini-btn" id="btPdfWmNextPageBtn" ${clampedPage >= previewPageCount ? 'disabled' : ''}>Next</button>
              </div>
            </div>
            <div class="bt-canvas-frame bt-wm-canvas-wrap">
              <canvas id="btPdfWmPreviewCanvas"></canvas>
            </div>
            <div class="bt-wm-preview-foot">
              <span class="bt-tabular" id="btPdfWmPreviewStatus">${previewBadgeText}</span>
              <span class="bt-tabular">${activePreview ? this.escapeHtml(activePreview.name) : 'A4 Reference Sheet'}</span>
            </div>
          </div>
        </div>
      `;
    } else if (this.pdfToolMode === 'protect') {
      const targets = this.getProtectTargetPdfs();
      const isBatch = targets.length > 1;
      const canEncrypt = targets.length > 0 && hasEffectivePdfProtection(this.getPdfSecurityOptions()) && !this.pdfToolBusy;
      bodyHtml = `
        <div class="bt-panel-block">
          <div class="bt-block-head">
            <span class="bt-tabular">Target PDFs (${targets.length} file${targets.length === 1 ? '' : 's'} queued)</span>
            <div class="bt-row-btns">
              ${this.pdfSecLastOutput ? '<button type="button" class="bt-ghost-btn" id="btPdfSecOpenOutBtn">Open Output in Reader</button>' : ''}
              ${targets.length > 0 ? '<button type="button" class="bt-ghost-btn" id="btPdfSecClearQueueBtn">Clear Queue</button>' : ''}
              <button type="button" class="bt-primary-btn" id="btPdfSecAddPdfsBtn">+ Add PDFs</button>
            </div>
          </div>
          ${
            targets.length === 0
              ? '<p class="bt-muted-copy">Drop or add one or more PDF files to apply password protection and printing/copying/editing permission restrictions.</p>'
              : `<div class="bt-queue-list">
                  ${targets
                    .map(
                      (p, idx) => `
                    <div class="bt-queue-row">
                      <span class="bt-queue-name">${idx + 1}. ${this.escapeHtml(p.name)}</span>
                      <span class="bt-queue-meta">${p.pageCount}p · ${formatFileSize(p.bytes.byteLength)}</span>
                      <button type="button" class="bt-icon-del" data-sec-del-pdf="${this.escapeHtml(p.id)}" aria-label="Remove PDF" ${this.pdfToolBusy ? 'disabled' : ''}>×</button>
                    </div>
                  `,
                    )
                    .join('')}
                </div>`
          }
        </div>
        ${this.renderPdfSecurityPanel('Password & Permission Restrictions')}
        <div class="bt-panel-block">
          <div class="bt-btn-row">
            <button type="button" class="bt-primary-btn" id="btPdfRunProtectBtn" ${!canEncrypt ? 'disabled' : ''}>
              ${this.pdfToolBusy ? 'Encrypting...' : isBatch ? `Batch Encrypt ${targets.length} PDFs (.ZIP)` : 'Encrypt & Download PDF'}
            </button>
            <button type="button" class="bt-ghost-btn" id="btPdfSecLockPresetBtn">Lock Print &amp; Copy</button>
          </div>
        </div>
      `;
    } else {
      const single = this.pdfSingleItem;
      const singleBanner = `
        <div class="bt-panel-block">
          <div class="bt-block-head">
            <span>Target PDF: ${single ? `${this.escapeHtml(single.name)} · ${single.pageCount} pages · ${formatFileSize(single.bytes.byteLength)}` : 'None selected'}</span>
            <div class="bt-row-btns">
              ${single ? '<button type="button" class="bt-ghost-btn" id="btPdfSendToReaderBtn">Open in Reader</button>' : ''}
              <button type="button" class="bt-ghost-btn" id="btPdfPickSingleBtn">${single ? 'Switch PDF' : 'Choose PDF'}</button>
            </div>
          </div>
          ${!single ? '<p class="bt-muted-copy">Choose a PDF file (or open one in PDF Reader first) to operate on its pages.</p>' : ''}
        </div>
      `;

      let opHtml = '';
      if (this.pdfToolMode === 'split') {
        opHtml = `
          <div class="bt-panel-block">
            <label class="bt-field">
              <span>Page Range (e.g. 1-3, 5, 8)</span>
              <input type="text" id="btPdfRangeInp" class="bt-input" value="${this.escapeHtml(this.pdfPageRangeSpec)}" placeholder="1-3, 5" />
            </label>
            <div class="bt-btn-row">
              <button type="button" class="bt-primary-btn" id="btPdfExtractRangeBtn" ${!single || this.pdfToolBusy ? 'disabled' : ''}>Extract Selected Pages (PDF)</button>
              <button type="button" class="bt-ghost-btn" id="btPdfSplitAllZipBtn" ${!single || this.pdfToolBusy ? 'disabled' : ''}>Split Every Page -> ZIP</button>
            </div>
          </div>
        `;
      } else if (this.pdfToolMode === 'rotate') {
        opHtml = `
          <div class="bt-panel-block">
            <div class="bt-field-grid">
              <label class="bt-field">
                <span>Rotation Angle</span>
                <select id="btPdfRotDegSel" class="bt-input">
                  <option value="90" ${this.pdfRotateDeg === 90 ? 'selected' : ''}>90° Clockwise</option>
                  <option value="180" ${this.pdfRotateDeg === 180 ? 'selected' : ''}>180° Flip</option>
                  <option value="270" ${this.pdfRotateDeg === 270 ? 'selected' : ''}>270° Counter-Clockwise</option>
                </select>
              </label>
              <label class="bt-field">
                <span>Page Range (blank = all pages)</span>
                <input type="text" id="btPdfRotRangeInp" class="bt-input" value="${this.escapeHtml(this.pdfPageRangeSpec)}" placeholder="All pages" />
              </label>
            </div>
            <div class="bt-btn-row">
              <button type="button" class="bt-primary-btn" id="btPdfRunRotateBtn" ${!single || this.pdfToolBusy ? 'disabled' : ''}>Rotate &amp; Download PDF</button>
            </div>
          </div>
        `;
      } else {
        opHtml = `
          <div class="bt-panel-block">
            <div class="bt-field-grid">
              <label class="bt-field">
                <span>Image Format</span>
                <select id="btPdf2ImgFmtSel" class="bt-input">
                  <option value="image/png" ${this.pdfToImgFormat === 'image/png' ? 'selected' : ''}>PNG (.png)</option>
                  <option value="image/jpeg" ${this.pdfToImgFormat === 'image/jpeg' ? 'selected' : ''}>JPEG (.jpg)</option>
                </select>
              </label>
              <label class="bt-field">
                <span>Render Scale (DPI)</span>
                <select id="btPdf2ImgScaleSel" class="bt-input">
                  <option value="1" ${this.pdfToImgScale === 1 ? 'selected' : ''}>1× (72 DPI)</option>
                  <option value="1.5" ${this.pdfToImgScale === 1.5 ? 'selected' : ''}>1.5× (108 DPI)</option>
                  <option value="2" ${this.pdfToImgScale === 2 ? 'selected' : ''}>2× (144 DPI)</option>
                  <option value="3" ${this.pdfToImgScale === 3 ? 'selected' : ''}>3× (216 DPI)</option>
                </select>
              </label>
              <label class="bt-field">
                <span>Pages (blank = all)</span>
                <input type="text" id="btPdf2ImgRangeInp" class="bt-input" value="${this.escapeHtml(this.pdfPageRangeSpec)}" placeholder="All pages" />
              </label>
            </div>
            <div class="bt-btn-row">
              <button type="button" class="bt-primary-btn" id="btPdfRunToImgBtn" ${!single || this.pdfToolBusy ? 'disabled' : ''}>Render Pages &amp; Download ZIP</button>
            </div>
          </div>
        `;
      }

      bodyHtml =
        singleBanner +
        opHtml +
        (this.pdfToolMode === 'split' || this.pdfToolMode === 'rotate' ? this.renderPdfSecurityPanel() : '');
    }

    this.stageEl.innerHTML = `
      <div class="bt-pdf-toolkit">
        <div class="bt-subtabs">
          ${subTabs
            .map(
              (t) => `<button type="button" class="bt-subtab ${this.pdfToolMode === t.id ? 'is-active' : ''}" data-pdf-mode="${t.id}">${t.label}</button>`,
            )
            .join('')}
        </div>
        ${bodyHtml}
      </div>
    `;

    this.bindPdfToolkitEvents();
  }

  private bindPdfToolkitEvents(): void {
    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-pdf-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.pdfMode as PdfToolMode;
        this.pdfToolMode = nextMode;
        if (nextMode === 'protect') {
          this.pdfSecEnabled = true;
        }
        this.render();
      });
    });

    this.bindPdfSecurityEvents();

    this.stageEl.querySelector('#btPdfAddMergeBtn')?.addEventListener('click', () => {
      this.pickTempFiles('.pdf,application/pdf', true, (files) => void this.addFilesToPdfMerge(files));
    });
    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-merge-up]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.mergeUp);
        if (i > 0) {
          [this.pdfMergeQueue[i - 1], this.pdfMergeQueue[i]] = [this.pdfMergeQueue[i], this.pdfMergeQueue[i - 1]];
          this.render();
        }
      });
    });
    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-merge-down]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.mergeDown);
        if (i < this.pdfMergeQueue.length - 1) {
          [this.pdfMergeQueue[i + 1], this.pdfMergeQueue[i]] = [this.pdfMergeQueue[i], this.pdfMergeQueue[i + 1]];
          this.render();
        }
      });
    });
    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-merge-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.pdfMergeQueue.splice(Number(btn.dataset.mergeDel), 1);
        this.render();
      });
    });

    this.stageEl.querySelector('#btPdfRunMergeBtn')?.addEventListener('click', () => {
      void (async () => {
        const totalInBytes = this.pdfMergeQueue.reduce((sum, p) => sum + p.bytes.byteLength, 0);
        const fileCount = this.pdfMergeQueue.length;
        try {
          this.pdfToolBusy = true;
          this.render();
          this.startProgress('pdf-tools', 'Merging PDFs', `Combining ${fileCount} files...`, fileCount);
          await this.yieldFrame();
          const rawMerged = await mergePdfBytes(this.pdfMergeQueue.map((p) => p.bytes));
          const { bytes: out, encrypted } = await this.maybeProtectPdfBytes(rawMerged);
          this.triggerDownload('merged-document.pdf', out, 'application/pdf');
          const summary = `merged-document.pdf (${formatFileSize(out.byteLength)}${encrypted ? ' · Encrypted' : ''})`;
          this.appendConversionLog({
            suite: 'pdf-tools',
            operation: 'Merge PDFs',
            sourceName: `${fileCount} PDF file(s)`,
            targetFormat: 'PDF',
            inputBytes: totalInBytes,
            outputBytes: out.byteLength,
            itemCount: Math.max(1, fileCount),
            status: 'success',
            detail: `Merged ${fileCount} PDFs into merged-document.pdf${encrypted ? ' (128-bit protected)' : ''}`,
          });
          this.finishProgressSuccess('pdf-tools', 'PDFs merged', summary);
          this.setStatus(`Merged ${fileCount} PDFs (${formatFileSize(out.byteLength)})${encrypted ? ' with protection' : ''}.`, 'ok');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.appendConversionLog({
            suite: 'pdf-tools',
            operation: 'Merge PDFs',
            sourceName: `${fileCount} PDF file(s)`,
            targetFormat: 'PDF',
            inputBytes: totalInBytes,
            outputBytes: 0,
            itemCount: Math.max(1, fileCount),
            status: 'error',
            detail: msg,
          });
          this.finishProgressError('pdf-tools', 'Merge failed', msg);
          this.setStatus(`Merge failed: ${msg}`, 'error');
        } finally {
          this.pdfToolBusy = false;
          this.render();
        }
      })();
    });

    this.stageEl.querySelector('#btPdfAddImgBtn')?.addEventListener('click', () => {
      this.pickTempFiles('image/*', true, (files) => void this.addImagesToPdfImgQueue(files));
    });
    const imgSizeSel = this.stageEl.querySelector<HTMLSelectElement>('#btPdfImgSizeSel');
    imgSizeSel?.addEventListener('change', () => {
      this.pdfImgPageSize = imgSizeSel.value as 'fit' | 'a4' | 'letter';
    });
    const imgMarginInp = this.stageEl.querySelector<HTMLInputElement>('#btPdfImgMarginInp');
    imgMarginInp?.addEventListener('change', () => {
      this.pdfImgMarginPt = Math.max(0, Math.min(120, Number(imgMarginInp.value) || 0));
    });
    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-i2p-up]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.i2pUp);
        if (i > 0) {
          [this.pdfImgToPdfQueue[i - 1], this.pdfImgToPdfQueue[i]] = [this.pdfImgToPdfQueue[i], this.pdfImgToPdfQueue[i - 1]];
          this.render();
        }
      });
    });
    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-i2p-down]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.i2pDown);
        if (i < this.pdfImgToPdfQueue.length - 1) {
          [this.pdfImgToPdfQueue[i + 1], this.pdfImgToPdfQueue[i]] = [this.pdfImgToPdfQueue[i], this.pdfImgToPdfQueue[i + 1]];
          this.render();
        }
      });
    });
    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-i2p-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.pdfImgToPdfQueue.splice(Number(btn.dataset.i2pDel), 1);
        this.render();
      });
    });

    this.stageEl.querySelector('#btPdfBuildImgBtn')?.addEventListener('click', () => {
      void (async () => {
        const total = this.pdfImgToPdfQueue.length;
        const totalInBytes = this.pdfImgToPdfQueue.reduce((sum, img) => sum + img.bytes.byteLength, 0);
        try {
          this.pdfToolBusy = true;
          this.render();
          this.startProgress('pdf-tools', 'Building PDF from images', `Preparing ${total} image(s)...`, total);
          const prepared: Array<{ bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' }> = [];
          for (let i = 0; i < total; i++) {
            const img = this.pdfImgToPdfQueue[i];
            this.updateProgress({
              completedCount: i,
              percent: computeProgressPercent(i, total, 5, 75),
              detail: `Embedding ${img.name}...`,
            });
            await this.yieldFrame();
            if (img.mimeType === 'image/png' || img.mimeType === 'image/jpeg') {
              prepared.push({ bytes: img.bytes, mimeType: img.mimeType });
            } else {
              const canvas = await this.renderImageToCanvas(img, img.naturalWidth, img.naturalHeight);
              const pngBytes = await this.canvasToBytes(canvas, 'image/png', 1);
              prepared.push({ bytes: pngBytes, mimeType: 'image/png' });
            }
          }
          this.updateProgress({ completedCount: total, percent: 85, detail: 'Compiling PDF document...' });
          const rawPdf = await imagesToPdfBytes(prepared, {
            pageSize: this.pdfImgPageSize,
            marginPt: this.pdfImgMarginPt,
          });
          const { bytes: out, encrypted } = await this.maybeProtectPdfBytes(rawPdf);
          this.triggerDownload('images-compiled.pdf', out, 'application/pdf');
          const summary = `images-compiled.pdf (${prepared.length} pages · ${formatFileSize(out.byteLength)}${encrypted ? ' · Encrypted' : ''})`;
          this.appendConversionLog({
            suite: 'pdf-tools',
            operation: 'Images to PDF',
            sourceName: `${prepared.length} image(s)`,
            targetFormat: 'PDF',
            inputBytes: totalInBytes,
            outputBytes: out.byteLength,
            itemCount: Math.max(1, prepared.length),
            status: 'success',
            detail: `${prepared.length} page(s) · ${this.pdfImgPageSize.toUpperCase()}${encrypted ? ' · 128-bit protected' : ''}`,
          });
          this.finishProgressSuccess('pdf-tools', 'PDF created', summary);
          this.setStatus(`Created PDF from ${prepared.length} image(s) (${formatFileSize(out.byteLength)})${encrypted ? ' with protection' : ''}.`, 'ok');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.appendConversionLog({
            suite: 'pdf-tools',
            operation: 'Images to PDF',
            sourceName: `${total} image(s)`,
            targetFormat: 'PDF',
            inputBytes: totalInBytes,
            outputBytes: 0,
            itemCount: Math.max(1, total),
            status: 'error',
            detail: msg,
          });
          this.finishProgressError('pdf-tools', 'PDF creation failed', msg);
          this.setStatus(`PDF creation failed: ${msg}`, 'error');
        } finally {
          this.pdfToolBusy = false;
          this.render();
        }
      })();
    });

    this.stageEl.querySelector('#btPdfPickSingleBtn')?.addEventListener('click', () => {
      this.pickTempFiles('.pdf,application/pdf', false, (files) => {
        const f = files[0];
        if (f) {
          void f.arrayBuffer().then((buf) => this.loadPdfIntoToolkitSingle(f.name, new Uint8Array(buf), true));
        }
      });
    });
    this.stageEl.querySelector('#btPdfSendToReaderBtn')?.addEventListener('click', () => {
      if (this.pdfSingleItem) {
        void this.loadPdfIntoReader(this.pdfSingleItem.name, this.pdfSingleItem.bytes);
      }
    });

    this.stageEl.querySelector('#btPdfExtractRangeBtn')?.addEventListener('click', () => {
      if (!this.pdfSingleItem) return;
      const spec = this.stageEl.querySelector<HTMLInputElement>('#btPdfRangeInp')?.value ?? '';
      this.pdfPageRangeSpec = spec;
      const pages = parsePageRanges(spec, this.pdfSingleItem.pageCount);
      const srcItem = this.pdfSingleItem;
      void (async () => {
        try {
          this.pdfToolBusy = true;
          this.render();
          this.startProgress('pdf-tools', 'Extracting PDF pages', `Extracting ${pages.length} page(s)...`, pages.length);
          await this.yieldFrame();
          const rawSplit = await splitPdfBytes(srcItem.bytes, pages);
          const { bytes: out, encrypted } = await this.maybeProtectPdfBytes(rawSplit);
          const outName = `${stripFileExtension(srcItem.name)}-pages.pdf`;
          this.triggerDownload(outName, out, 'application/pdf');
          this.appendConversionLog({
            suite: 'pdf-tools',
            operation: 'Extract PDF Pages',
            sourceName: srcItem.name,
            targetFormat: 'PDF',
            inputBytes: srcItem.bytes.byteLength,
            outputBytes: out.byteLength,
            itemCount: Math.max(1, pages.length),
            status: 'success',
            detail: `Extracted ${pages.length} page(s) (${spec || 'all'})${encrypted ? ' · 128-bit protected' : ''}`,
          });
          this.finishProgressSuccess('pdf-tools', 'Pages extracted', `${outName} (${formatFileSize(out.byteLength)}${encrypted ? ' · Encrypted' : ''})`);
          this.setStatus(`Extracted ${pages.length} page(s) to ${outName} (${formatFileSize(out.byteLength)})${encrypted ? ' with protection' : ''}.`, 'ok');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.appendConversionLog({
            suite: 'pdf-tools',
            operation: 'Extract PDF Pages',
            sourceName: srcItem.name,
            targetFormat: 'PDF',
            inputBytes: srcItem.bytes.byteLength,
            outputBytes: 0,
            itemCount: Math.max(1, pages.length),
            status: 'error',
            detail: msg,
          });
          this.finishProgressError('pdf-tools', 'Extract failed', msg);
          this.setStatus(`Extract failed: ${msg}`, 'error');
        } finally {
          this.pdfToolBusy = false;
          this.render();
        }
      })();
    });

    this.stageEl.querySelector('#btPdfSplitAllZipBtn')?.addEventListener('click', () => {
      if (!this.pdfSingleItem) return;
      const srcItem = this.pdfSingleItem;
      void (async () => {
        try {
          this.pdfToolBusy = true;
          this.render();
          const base = stripFileExtension(srcItem.name);
          this.startProgress('pdf-tools', 'Splitting PDF pages', `Splitting ${srcItem.pageCount} pages...`, srcItem.pageCount);
          await this.yieldFrame();
          const parts = await splitPdfEveryPageBytes(srcItem.bytes);
          const securedParts: Array<{ pageNumber: number; bytes: Uint8Array }> = [];
          let anyEncrypted = false;
          for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            const res = await this.maybeProtectPdfBytes(p.bytes);
            if (res.encrypted) anyEncrypted = true;
            securedParts.push({ pageNumber: p.pageNumber, bytes: res.bytes });
          }
          this.updateProgress({ completedCount: securedParts.length, percent: 60, detail: `Packaging ${securedParts.length} pages into ZIP...` });
          const zipBytes = await buildZipBytes(
            securedParts.map((p) => ({
              path: `${base}-page-${String(p.pageNumber).padStart(3, '0')}.pdf`,
              data: p.bytes,
            })),
            6,
            (pct) => {
              this.updateProgress({ percent: computeProgressPercent(pct, 100, 60, 99) });
            },
          );
          this.triggerDownload(`${base}-split-pages.zip`, zipBytes, 'application/zip');
          this.appendConversionLog({
            suite: 'pdf-tools',
            operation: 'Split PDF to ZIP',
            sourceName: srcItem.name,
            targetFormat: 'ZIP',
            inputBytes: srcItem.bytes.byteLength,
            outputBytes: zipBytes.byteLength,
            itemCount: securedParts.length,
            status: 'success',
            detail: `Split into ${securedParts.length} page PDFs${anyEncrypted ? ' (128-bit protected)' : ''}`,
          });
          this.finishProgressSuccess('pdf-tools', 'PDF split complete', `${securedParts.length} pages -> ${base}-split-pages.zip`);
          this.setStatus(`Split ${securedParts.length} pages into ${base}-split-pages.zip${anyEncrypted ? ' (protected)' : ''}.`, 'ok');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.appendConversionLog({
            suite: 'pdf-tools',
            operation: 'Split PDF to ZIP',
            sourceName: srcItem.name,
            targetFormat: 'ZIP',
            inputBytes: srcItem.bytes.byteLength,
            outputBytes: 0,
            itemCount: srcItem.pageCount,
            status: 'error',
            detail: msg,
          });
          this.finishProgressError('pdf-tools', 'Split failed', msg);
          this.setStatus(`Split failed: ${msg}`, 'error');
        } finally {
          this.pdfToolBusy = false;
          this.render();
        }
      })();
    });

    const rotSel = this.stageEl.querySelector<HTMLSelectElement>('#btPdfRotDegSel');
    rotSel?.addEventListener('change', () => {
      this.pdfRotateDeg = Number(rotSel.value) as 90 | 180 | 270;
    });
    this.stageEl.querySelector('#btPdfRunRotateBtn')?.addEventListener('click', () => {
      if (!this.pdfSingleItem) return;
      const srcItem = this.pdfSingleItem;
      const spec = this.stageEl.querySelector<HTMLInputElement>('#btPdfRotRangeInp')?.value.trim() ?? '';
      this.pdfPageRangeSpec = spec;
      const pages = spec ? parsePageRanges(spec, srcItem.pageCount) : undefined;
      void (async () => {
        try {
          this.pdfToolBusy = true;
          this.render();
          this.startProgress('pdf-tools', 'Rotating PDF pages', `Applying ${this.pdfRotateDeg}° rotation...`, 1);
          await this.yieldFrame();
          const rawRotated = await rotatePdfBytes(srcItem.bytes, this.pdfRotateDeg, pages);
          const { bytes: out, encrypted } = await this.maybeProtectPdfBytes(rawRotated);
          const outName = `${stripFileExtension(srcItem.name)}-rotated.pdf`;
          this.triggerDownload(outName, out, 'application/pdf');
          this.appendConversionLog({
            suite: 'pdf-tools',
            operation: 'Rotate PDF',
            sourceName: srcItem.name,
            targetFormat: 'PDF',
            inputBytes: srcItem.bytes.byteLength,
            outputBytes: out.byteLength,
            itemCount: pages ? pages.length : srcItem.pageCount,
            status: 'success',
            detail: `Rotated ${this.pdfRotateDeg} deg (${spec || 'all pages'})${encrypted ? ' · 128-bit protected' : ''}`,
          });
          this.finishProgressSuccess('pdf-tools', 'PDF rotated', `${outName} (${this.pdfRotateDeg}°${encrypted ? ' · Encrypted' : ''})`);
          this.setStatus(`Rotated PDF by ${this.pdfRotateDeg}° -> ${outName}${encrypted ? ' with protection' : ''}.`, 'ok');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.appendConversionLog({
            suite: 'pdf-tools',
            operation: 'Rotate PDF',
            sourceName: srcItem.name,
            targetFormat: 'PDF',
            inputBytes: srcItem.bytes.byteLength,
            outputBytes: 0,
            itemCount: 1,
            status: 'error',
            detail: msg,
          });
          this.finishProgressError('pdf-tools', 'Rotate failed', msg);
          this.setStatus(`Rotate failed: ${msg}`, 'error');
        } finally {
          this.pdfToolBusy = false;
          this.render();
        }
      })();
    });

    const fmtSel = this.stageEl.querySelector<HTMLSelectElement>('#btPdf2ImgFmtSel');
    fmtSel?.addEventListener('change', () => {
      this.pdfToImgFormat = fmtSel.value as 'image/png' | 'image/jpeg';
    });
    const scaleSel = this.stageEl.querySelector<HTMLSelectElement>('#btPdf2ImgScaleSel');
    scaleSel?.addEventListener('change', () => {
      this.pdfToImgScale = Number(scaleSel.value) || 2;
    });
    this.stageEl.querySelector('#btPdfRunToImgBtn')?.addEventListener('click', () => {
      if (!this.pdfSingleItem) return;
      const spec = this.stageEl.querySelector<HTMLInputElement>('#btPdf2ImgRangeInp')?.value.trim() ?? '';
      this.pdfPageRangeSpec = spec;
      void this.exportPdfPagesAsImages(this.pdfSingleItem, spec);
    });

    // Watermark & Meta mode event bindings
    if (this.pdfToolMode === 'watermark') {
      this.stageEl.querySelector('#btPdfWmAddPdfsBtn')?.addEventListener('click', () => {
        this.pickTempFiles('.pdf,application/pdf', true, (files) => void this.addFilesToPdfWatermarkQueue(files));
      });
      this.stageEl.querySelector('#btPdfWmClearQueueBtn')?.addEventListener('click', () => {
        this.pdfWatermarkQueue = [];
        this.pdfSingleItem = null;
        this.pdfWatermarkSelectedId = null;
        this.pdfWmBaseCacheKey = '';
        this.pdfWmPreviewRemovalStats = null;
        this.render();
      });
      this.stageEl.querySelector('#btPdfWmOpenInReaderBtn')?.addEventListener('click', () => {
        const active = this.getActiveWatermarkPreviewPdf();
        if (active) void this.loadPdfIntoReader(active.name, active.bytes);
      });
      this.stageEl.querySelector('#btPdfWmPreviewResultBtn')?.addEventListener('click', () => {
        if (this.pdfWmLastOutput) {
          void this.loadPdfIntoReader(this.pdfWmLastOutput.name, this.pdfWmLastOutput.bytes);
        }
      });

      this.stageEl.querySelectorAll<HTMLElement>('[data-wm-select-pdf]').forEach((row) => {
        row.addEventListener('click', (ev) => {
          if ((ev.target as HTMLElement).closest('button')) return;
          const id = row.dataset.wmSelectPdf;
          if (!id || id === this.pdfWatermarkSelectedId) return;
          this.pdfWatermarkSelectedId = id;
          this.pdfWatermarkPreviewPage = 1;
          this.pdfWmBaseCacheKey = '';
          this.pdfWmPreviewRemovalStats = null;
          this.render();
        });
      });

      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-wm-del-pdf]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.wmDelPdf;
          if (!id) return;
          this.pdfWatermarkQueue = this.pdfWatermarkQueue.filter((q) => q.id !== id);
          if (this.pdfSingleItem?.id === id) {
            this.pdfSingleItem = this.pdfWatermarkQueue[0] ?? null;
          }
          if (this.pdfWatermarkSelectedId === id) {
            this.pdfWatermarkSelectedId = this.pdfWatermarkQueue[0]?.id ?? null;
            this.pdfWatermarkPreviewPage = 1;
            this.pdfWmBaseCacheKey = '';
            this.pdfWmPreviewRemovalStats = null;
          }
          this.render();
        });
      });

      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-wm-action]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.dataset.wmAction as 'add' | 'remove' | undefined;
          if (!next || next === this.pdfWatermarkActionMode) return;
          this.pdfWatermarkActionMode = next;
          this.pdfWmBaseCacheKey = '';
          this.render();
        });
      });

      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-wm-kind]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.dataset.wmKind as WatermarkMode | undefined;
          if (!next || next === this.pdfWatermarkMode) return;
          this.pdfWatermarkMode = next;
          this.render();
        });
      });

      const wmTextInp = this.stageEl.querySelector<HTMLInputElement>('#btPdfWmTextInp');
      wmTextInp?.addEventListener('input', () => {
        this.pdfWatermarkText = wmTextInp.value;
        this.paintWatermarkLivePreview();
      });

      const wmFontSel = this.stageEl.querySelector<HTMLSelectElement>('#btPdfWmFontSel');
      wmFontSel?.addEventListener('change', () => {
        this.pdfWatermarkFont = wmFontSel.value as WatermarkFontId;
        this.paintWatermarkLivePreview();
      });

      const wmSizeRange = this.stageEl.querySelector<HTMLInputElement>('#btPdfWmSizeRange');
      wmSizeRange?.addEventListener('input', () => {
        this.pdfWatermarkSize = Number(wmSizeRange.value) || 42;
        const valEl = this.stageEl.querySelector('#btPdfWmSizeVal');
        if (valEl) valEl.textContent = String(this.pdfWatermarkSize);
        this.paintWatermarkLivePreview();
      });

      const wmColorInp = this.stageEl.querySelector<HTMLInputElement>('#btPdfWmColorInp');
      wmColorInp?.addEventListener('input', () => {
        this.pdfWatermarkColor = wmColorInp.value;
        this.stageEl.querySelectorAll<HTMLElement>('[data-wm-color]').forEach((sw) => {
          sw.classList.toggle('is-active', sw.dataset.wmColor?.toLowerCase() === this.pdfWatermarkColor.toLowerCase());
        });
        this.paintWatermarkLivePreview();
      });

      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-wm-color]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const hex = btn.dataset.wmColor;
          if (!hex) return;
          this.pdfWatermarkColor = hex;
          if (wmColorInp) wmColorInp.value = hex;
          this.stageEl.querySelectorAll<HTMLElement>('[data-wm-color]').forEach((sw) => {
            sw.classList.toggle('is-active', sw.dataset.wmColor === hex);
          });
          this.paintWatermarkLivePreview();
        });
      });

      this.stageEl.querySelector('#btPdfWmPickImgBtn')?.addEventListener('click', () => {
        this.pickTempFiles('image/*', false, (files) => {
          const f = files[0];
          if (f) void this.setWatermarkImageFile(f);
        });
      });

      this.stageEl.querySelector('#btPdfWmClearImgBtn')?.addEventListener('click', () => {
        if (this.pdfWatermarkImageUrl) URL.revokeObjectURL(this.pdfWatermarkImageUrl);
        this.pdfWatermarkImageName = '';
        this.pdfWatermarkImageBytes = null;
        this.pdfWatermarkImageUrl = '';
        this.pdfWatermarkImageBitmap = null;
        if (this.pdfWatermarkMode === 'image') this.pdfWatermarkMode = 'text';
        this.render();
      });

      const imgScaleRange = this.stageEl.querySelector<HTMLInputElement>('#btPdfWmImgScaleRange');
      imgScaleRange?.addEventListener('input', () => {
        this.pdfWatermarkImageScalePct = Number(imgScaleRange.value) || 28;
        const valEl = this.stageEl.querySelector('#btPdfWmImgScaleVal');
        if (valEl) valEl.textContent = String(this.pdfWatermarkImageScalePct);
        this.paintWatermarkLivePreview();
      });

      const posSel = this.stageEl.querySelector<HTMLSelectElement>('#btPdfWmPosSel');
      posSel?.addEventListener('change', () => {
        const prevPos = this.pdfWatermarkPosition;
        this.pdfWatermarkPosition = posSel.value as WatermarkPosition;
        if ((this.pdfWatermarkPosition === 'diagonal' || this.pdfWatermarkPosition === 'tiled') && this.pdfWatermarkRotation === 0) {
          this.pdfWatermarkRotation = 32;
        } else if (this.pdfWatermarkPosition !== 'diagonal' && this.pdfWatermarkPosition !== 'tiled' && prevPos !== this.pdfWatermarkPosition && this.pdfWatermarkRotation === 32) {
          this.pdfWatermarkRotation = 0;
        }
        this.render();
      });

      const pagesInp = this.stageEl.querySelector<HTMLInputElement>('#btPdfWmPagesInp');
      pagesInp?.addEventListener('input', () => {
        this.pdfWatermarkPageRange = pagesInp.value;
        this.updateWatermarkPreviewFoot();
        this.scheduleWatermarkPreviewPaint();
      });

      const rotRange = this.stageEl.querySelector<HTMLInputElement>('#btPdfWmRotRange');
      const rotNum = this.stageEl.querySelector<HTMLInputElement>('#btPdfWmRotNum');
      const syncRotation = (rawDeg: number, fromNumberInput = false) => {
        const clamped = Math.max(-180, Math.min(180, Math.round(Number.isFinite(rawDeg) ? rawDeg : 0)));
        this.pdfWatermarkRotation = clamped;
        if (rotRange) rotRange.value = String(clamped);
        if (rotNum && (!fromNumberInput || rotNum.value !== String(clamped))) {
          rotNum.value = String(clamped);
        }
        this.stageEl.querySelectorAll<HTMLButtonElement>('[data-wm-rot-preset]').forEach((btn) => {
          btn.classList.toggle('is-active', Number(btn.dataset.wmRotPreset) === clamped);
        });
        this.updateWatermarkPreviewFoot();
        this.scheduleWatermarkPreviewPaint();
      };
      rotRange?.addEventListener('input', () => {
        syncRotation(Number(rotRange.value));
      });
      rotNum?.addEventListener('input', () => {
        if (rotNum.value === '' || rotNum.value === '-') return;
        syncRotation(Number(rotNum.value), true);
      });
      rotNum?.addEventListener('blur', () => {
        syncRotation(rotNum.value === '' || rotNum.value === '-' ? 0 : Number(rotNum.value));
      });
      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-wm-rot-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          syncRotation(Number(btn.dataset.wmRotPreset));
        });
      });

      const wmOpRange = this.stageEl.querySelector<HTMLInputElement>('#btPdfWmOpacity');
      const wmOpNum = this.stageEl.querySelector<HTMLInputElement>('#btPdfWmOpNum');
      const syncOpacity = (rawPct: number, fromNumberInput = false) => {
        const clampedPct = Math.max(5, Math.min(95, Math.round(Number.isFinite(rawPct) ? rawPct : 24)));
        this.pdfWatermarkOpacity = clampedPct / 100;
        if (wmOpRange) wmOpRange.value = String(clampedPct);
        if (wmOpNum && (!fromNumberInput || wmOpNum.value !== String(clampedPct))) {
          wmOpNum.value = String(clampedPct);
        }
        this.stageEl.querySelectorAll<HTMLButtonElement>('[data-wm-op-preset]').forEach((btn) => {
          btn.classList.toggle('is-active', Number(btn.dataset.wmOpPreset) === clampedPct);
        });
        this.updateWatermarkPreviewFoot();
        this.scheduleWatermarkPreviewPaint();
      };
      wmOpRange?.addEventListener('input', () => {
        syncOpacity(Number(wmOpRange.value));
      });
      wmOpNum?.addEventListener('input', () => {
        if (wmOpNum.value === '') return;
        const parsed = Number(wmOpNum.value);
        if (Number.isFinite(parsed) && parsed >= 5) {
          syncOpacity(parsed, true);
        }
      });
      wmOpNum?.addEventListener('blur', () => {
        syncOpacity(wmOpNum.value === '' ? Math.round(this.pdfWatermarkOpacity * 100) : Number(wmOpNum.value));
      });
      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-wm-op-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          syncOpacity(Number(btn.dataset.wmOpPreset));
        });
      });

      const tileRange = this.stageEl.querySelector<HTMLInputElement>('#btPdfWmTileRange');
      tileRange?.addEventListener('input', () => {
        this.pdfWatermarkTileSpacing = Number(tileRange.value) || 220;
        const valEl = this.stageEl.querySelector('#btPdfWmTileVal');
        if (valEl) valEl.textContent = String(this.pdfWatermarkTileSpacing);
        this.scheduleWatermarkPreviewPaint();
      });

      const titleInp = this.stageEl.querySelector<HTMLInputElement>('#btPdfMetaTitleInp');
      titleInp?.addEventListener('input', () => {
        this.pdfMetaTitle = titleInp.value;
      });
      const authInp = this.stageEl.querySelector<HTMLInputElement>('#btPdfMetaAuthorInp');
      authInp?.addEventListener('input', () => {
        this.pdfMetaAuthor = authInp.value;
      });
      const stripChk = this.stageEl.querySelector<HTMLInputElement>('#btPdfStripMetaChk');
      stripChk?.addEventListener('change', () => {
        this.pdfStripMeta = stripChk.checked;
      });

      // Remove mode controls
      const rmTaggedChk = this.stageEl.querySelector<HTMLInputElement>('#btPdfRmTaggedChk');
      rmTaggedChk?.addEventListener('change', () => {
        this.pdfWmRemoveTagged = rmTaggedChk.checked;
        this.pdfWmBaseCacheKey = '';
        void this.refreshWatermarkPreview();
      });
      const rmAnnotsChk = this.stageEl.querySelector<HTMLInputElement>('#btPdfRmAnnotsChk');
      rmAnnotsChk?.addEventListener('change', () => {
        this.pdfWmRemoveAnnots = rmAnnotsChk.checked;
        this.pdfWmBaseCacheKey = '';
        void this.refreshWatermarkPreview();
      });
      const rmXObjChk = this.stageEl.querySelector<HTMLInputElement>('#btPdfRmXObjChk');
      rmXObjChk?.addEventListener('change', () => {
        this.pdfWmRemoveXObjects = rmXObjChk.checked;
        this.pdfWmBaseCacheKey = '';
        void this.refreshWatermarkPreview();
      });
      const rmStampsChk = this.stageEl.querySelector<HTMLInputElement>('#btPdfRmStampsChk');
      rmStampsChk?.addEventListener('change', () => {
        this.pdfWmRemoveStamps = rmStampsChk.checked;
        this.pdfWmBaseCacheKey = '';
        void this.refreshWatermarkPreview();
      });
      const rmTextInp = this.stageEl.querySelector<HTMLInputElement>('#btPdfRmTextInp');
      rmTextInp?.addEventListener('input', () => {
        this.pdfWmRemoveTextMatch = rmTextInp.value;
        this.pdfWmBaseCacheKey = '';
        if (this.pdfWmPreviewDebounceTimer !== null) {
          window.clearTimeout(this.pdfWmPreviewDebounceTimer);
        }
        this.pdfWmPreviewDebounceTimer = window.setTimeout(() => {
          this.pdfWmPreviewDebounceTimer = null;
          void this.refreshWatermarkPreview();
        }, 180);
      });

      // Preview controls
      this.stageEl.querySelector('#btPdfWmPrevOrigBtn')?.addEventListener('click', () => {
        if (!this.pdfWmPreviewShowCleaned) return;
        this.pdfWmPreviewShowCleaned = false;
        this.pdfWmBaseCacheKey = '';
        this.render();
      });
      this.stageEl.querySelector('#btPdfWmPrevCleanBtn')?.addEventListener('click', () => {
        if (this.pdfWmPreviewShowCleaned) return;
        this.pdfWmPreviewShowCleaned = true;
        this.pdfWmBaseCacheKey = '';
        this.render();
      });
      this.stageEl.querySelector('#btPdfWmPrevPageBtn')?.addEventListener('click', () => {
        if (this.pdfWatermarkPreviewPage > 1) {
          this.pdfWatermarkPreviewPage--;
          this.pdfWmBaseCacheKey = '';
          this.render();
        }
      });
      this.stageEl.querySelector('#btPdfWmNextPageBtn')?.addEventListener('click', () => {
        const active = this.getActiveWatermarkPreviewPdf();
        if (active && this.pdfWatermarkPreviewPage < active.pageCount) {
          this.pdfWatermarkPreviewPage++;
          this.pdfWmBaseCacheKey = '';
          this.render();
        }
      });

      this.stageEl.querySelector('#btPdfRunWatermarkBtn')?.addEventListener('click', () => {
        void this.runPdfWatermarkApply();
      });
      this.stageEl.querySelector('#btPdfRunRemoveWmBtn')?.addEventListener('click', () => {
        void this.runPdfWatermarkRemoval();
      });

      void this.refreshWatermarkPreview();
    } else if (this.pdfToolMode === 'protect') {
      this.stageEl.querySelector('#btPdfSecAddPdfsBtn')?.addEventListener('click', () => {
        this.pickTempFiles('.pdf,application/pdf', true, (files) => void this.addFilesToPdfProtectQueue(files));
      });
      this.stageEl.querySelector('#btPdfSecClearQueueBtn')?.addEventListener('click', () => {
        this.pdfProtectQueue = [];
        this.pdfSingleItem = null;
        this.render();
      });
      this.stageEl.querySelector('#btPdfSecOpenOutBtn')?.addEventListener('click', () => {
        if (this.pdfSecLastOutput) {
          void this.loadPdfIntoReader(this.pdfSecLastOutput.name, this.pdfSecLastOutput.bytes);
        }
      });
      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-sec-del-pdf]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.secDelPdf;
          if (this.pdfProtectQueue.length > 0) {
            this.pdfProtectQueue = this.pdfProtectQueue.filter((p) => p.id !== id);
          } else if (this.pdfSingleItem?.id === id) {
            this.pdfSingleItem = null;
          }
          this.render();
        });
      });
      this.stageEl.querySelector('#btPdfSecLockPresetBtn')?.addEventListener('click', () => {
        this.pdfSecEnabled = true;
        this.pdfSecAllowPrinting = false;
        this.pdfSecAllowCopying = false;
        this.pdfSecAllowModifying = false;
        this.render();
      });
      this.stageEl.querySelector('#btPdfRunProtectBtn')?.addEventListener('click', () => {
        void this.runPdfProtectExport();
      });
    } else if (this.pdfToolMode === 'organize') {
      this.stageEl.querySelector('#btPdfOrgPickBtn')?.addEventListener('click', () => {
        this.pickTempFiles('.pdf,application/pdf', false, (files) => {
          const f = files[0];
          if (f) {
            void f.arrayBuffer().then((buf) => this.loadPdfIntoToolkitSingle(f.name, new Uint8Array(buf), true));
          }
        });
      });
      this.stageEl.querySelector('#btPdfOrgResetBtn')?.addEventListener('click', () => {
        if (this.pdfSingleItem) {
          void this.loadPdfIntoToolkitSingle(this.pdfSingleItem.name, this.pdfSingleItem.bytes, false);
          this.render();
        }
      });
      this.stageEl.querySelector('#btPdfOrgOpenOutBtn')?.addEventListener('click', () => {
        if (this.pdfOrgLastOutput) {
          void this.loadPdfIntoReader(this.pdfOrgLastOutput.name, this.pdfOrgLastOutput.bytes);
        }
      });

      this.stageEl.querySelector('#btPdfOrgRotAll90Btn')?.addEventListener('click', () => {
        for (const p of this.pdfOrgPages) p.rotationDelta = (p.rotationDelta + 90) % 360;
        this.render();
      });
      this.stageEl.querySelector('#btPdfOrgRotAll180Btn')?.addEventListener('click', () => {
        for (const p of this.pdfOrgPages) p.rotationDelta = (p.rotationDelta + 180) % 360;
        this.render();
      });
      this.stageEl.querySelector('#btPdfOrgRotAll270Btn')?.addEventListener('click', () => {
        for (const p of this.pdfOrgPages) p.rotationDelta = (p.rotationDelta + 270) % 360;
        this.render();
      });
      this.stageEl.querySelector('#btPdfOrgRevBtn')?.addEventListener('click', () => {
        this.pdfOrgPages.reverse();
        this.render();
      });
      this.stageEl.querySelector('#btPdfOrgSelectAllBtn')?.addEventListener('click', () => {
        for (const p of this.pdfOrgPages) p.selected = true;
        this.render();
      });
      this.stageEl.querySelector('#btPdfOrgClearSelBtn')?.addEventListener('click', () => {
        for (const p of this.pdfOrgPages) p.selected = false;
        this.render();
      });
      this.stageEl.querySelector('#btPdfOrgDelSelBtn')?.addEventListener('click', () => {
        this.pdfOrgPages = this.pdfOrgPages.filter((p) => !p.selected);
        this.render();
      });

      this.stageEl.querySelectorAll<HTMLInputElement>('[data-org-chk]').forEach((chk) => {
        chk.addEventListener('change', () => {
          const id = chk.dataset.orgChk;
          const found = this.pdfOrgPages.find((p) => p.id === id);
          if (found) {
            found.selected = chk.checked;
            this.render();
          }
        });
      });

      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-org-left]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.orgLeft);
          if (i > 0) {
            [this.pdfOrgPages[i - 1], this.pdfOrgPages[i]] = [this.pdfOrgPages[i], this.pdfOrgPages[i - 1]];
            this.render();
          }
        });
      });
      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-org-right]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.orgRight);
          if (i < this.pdfOrgPages.length - 1) {
            [this.pdfOrgPages[i + 1], this.pdfOrgPages[i]] = [this.pdfOrgPages[i], this.pdfOrgPages[i + 1]];
            this.render();
          }
        });
      });
      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-org-rot-cw]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.orgRotCw);
          const p = this.pdfOrgPages[i];
          if (p) {
            p.rotationDelta = (p.rotationDelta + 90) % 360;
            this.render();
          }
        });
      });
      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-org-dup]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.orgDup);
          const p = this.pdfOrgPages[i];
          if (p) {
            const clone = {
              ...p,
              id: `orgp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
              selected: false,
            };
            this.pdfOrgPages.splice(i + 1, 0, clone);
            this.render();
          }
        });
      });
      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-org-del]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.orgDel);
          if (this.pdfOrgPages.length > 1) {
            this.pdfOrgPages.splice(i, 1);
            this.render();
          } else {
            this.setStatus('Cannot delete the last remaining page.', 'neutral');
          }
        });
      });

      this.stageEl.querySelector('#btPdfRunOrganizeBtn')?.addEventListener('click', () => {
        if (!this.pdfSingleItem) return;
        const srcItem = this.pdfSingleItem;
        const ops = this.pdfOrgPages.map((p) => ({
          originalIndex: p.originalIndex,
          rotationDelta: p.rotationDelta,
        }));
        void (async () => {
          try {
            this.pdfToolBusy = true;
            this.render();
            this.startProgress('pdf-tools', 'Organizing PDF pages', `Reordering ${ops.length} pages...`, 1);
            await this.yieldFrame();
            const rawOrg = await reorderAndRotatePdfBytes(srcItem.bytes, ops);
            const { bytes: out, encrypted } = await this.maybeProtectPdfBytes(rawOrg);
            const outName = `${stripFileExtension(srcItem.name)}-organized.pdf`;
            this.pdfOrgLastOutput = { name: outName, bytes: out };
            this.triggerDownload(outName, out, 'application/pdf');
            const summary = `${outName} (${ops.length} pages · ${formatFileSize(out.byteLength)}${encrypted ? ' · Encrypted' : ''})`;
            this.appendConversionLog({
              suite: 'pdf-tools',
              operation: 'Organize PDF Pages',
              sourceName: srcItem.name,
              targetFormat: 'PDF',
              inputBytes: srcItem.bytes.byteLength,
              outputBytes: out.byteLength,
              itemCount: ops.length,
              status: 'success',
              detail: `Reordered & rotated ${ops.length} pages${encrypted ? ' (128-bit protected)' : ''}`,
            });
            this.finishProgressSuccess('pdf-tools', 'PDF organized', summary);
            this.setStatus(`Organized PDF -> ${outName}${encrypted ? ' with protection' : ''}.`, 'ok');
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.appendConversionLog({
              suite: 'pdf-tools',
              operation: 'Organize PDF Pages',
              sourceName: srcItem.name,
              targetFormat: 'PDF',
              inputBytes: srcItem.bytes.byteLength,
              outputBytes: 0,
              itemCount: ops.length,
              status: 'error',
              detail: msg,
            });
            this.finishProgressError('pdf-tools', 'Organize failed', msg);
            this.setStatus(`Organize failed: ${msg}`, 'error');
          } finally {
            this.pdfToolBusy = false;
            this.render();
          }
        })();
      });

      void this.renderOrgThumbnails();
    }
  }

  private bindPdfSecurityEvents(): void {
    const syncSecurityStateUI = () => {
      const summaryEl = this.stageEl.querySelector('#btPdfSecSummary');
      if (summaryEl) {
        summaryEl.textContent = describePdfSecuritySummary(this.getPdfSecurityOptions());
      }
      const runBtn = this.stageEl.querySelector<HTMLButtonElement>('#btPdfRunProtectBtn');
      if (runBtn) {
        const targets = this.getProtectTargetPdfs();
        runBtn.disabled = targets.length === 0 || !hasEffectivePdfProtection(this.getPdfSecurityOptions()) || this.pdfToolBusy;
      }
    };

    const enabledChk = this.stageEl.querySelector<HTMLInputElement>('#btPdfSecEnabledChk');
    enabledChk?.addEventListener('change', () => {
      this.pdfSecEnabled = enabledChk.checked;
      this.render();
    });

    const userPwInp = this.stageEl.querySelector<HTMLInputElement>('#btPdfSecUserPwInp');
    const ownerPwInp = this.stageEl.querySelector<HTMLInputElement>('#btPdfSecOwnerPwInp');
    userPwInp?.addEventListener('input', () => {
      this.pdfSecUserPassword = userPwInp.value;
      syncSecurityStateUI();
    });
    ownerPwInp?.addEventListener('input', () => {
      this.pdfSecOwnerPassword = ownerPwInp.value;
      syncSecurityStateUI();
    });

    const togglePwBtn = this.stageEl.querySelector<HTMLButtonElement>('#btPdfSecTogglePwBtn');
    togglePwBtn?.addEventListener('click', () => {
      this.pdfSecShowPasswords = !this.pdfSecShowPasswords;
      const nextType = this.pdfSecShowPasswords ? 'text' : 'password';
      if (userPwInp) userPwInp.type = nextType;
      if (ownerPwInp) ownerPwInp.type = nextType;
      togglePwBtn.textContent = this.pdfSecShowPasswords ? 'Hide' : 'Show';
    });

    const allowPrintChk = this.stageEl.querySelector<HTMLInputElement>('#btPdfSecAllowPrintChk');
    allowPrintChk?.addEventListener('change', () => {
      this.pdfSecAllowPrinting = allowPrintChk.checked;
      syncSecurityStateUI();
    });

    const allowCopyChk = this.stageEl.querySelector<HTMLInputElement>('#btPdfSecAllowCopyChk');
    allowCopyChk?.addEventListener('change', () => {
      this.pdfSecAllowCopying = allowCopyChk.checked;
      syncSecurityStateUI();
    });

    const allowModChk = this.stageEl.querySelector<HTMLInputElement>('#btPdfSecAllowModifyChk');
    allowModChk?.addEventListener('change', () => {
      this.pdfSecAllowModifying = allowModChk.checked;
      syncSecurityStateUI();
    });
  }

  private updateWatermarkPreviewFoot(): void {
    const statusEl = this.stageEl.querySelector('#btPdfWmPreviewStatus');
    if (!statusEl) return;
    if (this.pdfWatermarkActionMode === 'remove') {
      statusEl.textContent = this.pdfWmPreviewShowCleaned
        ? this.pdfWmPreviewRemovalStats
          ? `After Removal · ${this.pdfWmPreviewRemovalStats.totalRemoved} watermark element(s) stripped`
          : 'After Removal Preview'
        : 'Original Document';
    } else {
      const active = this.getActiveWatermarkPreviewPdf();
      let rangeSuffix = '';
      if (active && this.pdfWatermarkPageRange.trim()) {
        const targetPages = parsePageRanges(this.pdfWatermarkPageRange, active.pageCount);
        if (targetPages.length > 0 && !targetPages.includes(this.pdfWatermarkPreviewPage)) {
          rangeSuffix = ' · page excluded by range';
        }
      }
      statusEl.textContent = `${this.pdfWatermarkPosition.toUpperCase()} · ${Math.round(this.pdfWatermarkOpacity * 100)}% opacity · ${this.pdfWatermarkRotation}°${rangeSuffix}`;
    }
  }

  private scheduleWatermarkPreviewPaint(): void {
    if (this.pdfWmPreviewRafId !== null) return;
    this.pdfWmPreviewRafId = window.requestAnimationFrame(() => {
      this.pdfWmPreviewRafId = null;
      if (!this.destroyed) {
        this.paintWatermarkLivePreview();
      }
    });
  }

  private async refreshWatermarkPreview(): Promise<void> {
    const canvas = this.stageEl.querySelector<HTMLCanvasElement>('#btPdfWmPreviewCanvas');
    if (!canvas) return;
    const seq = ++this.pdfWmPreviewSeq;
    const active = this.getActiveWatermarkPreviewPdf();

    if (!active) {
      this.pdfWmBaseCacheKey = 'blank-a4';
      this.pdfWmBaseCanvas = null;
      this.pdfWmBasePageWidthPt = 595.28;
      this.pdfWmBasePageHeightPt = 841.89;
      this.paintWatermarkLivePreview();
      return;
    }

    const pageNum = Math.max(1, Math.min(active.pageCount, this.pdfWatermarkPreviewPage));
    const removeKey =
      this.pdfWatermarkActionMode === 'remove' && this.pdfWmPreviewShowCleaned
        ? `clean:${this.pdfWmRemoveTagged ? 1 : 0}:${this.pdfWmRemoveAnnots ? 1 : 0}:${this.pdfWmRemoveStamps ? 1 : 0}:${this.pdfWmRemoveXObjects ? 1 : 0}:${this.pdfWmRemoveTextMatch.trim()}`
        : 'orig';
    const cacheKey = `${active.id}:${pageNum}:${removeKey}`;

    if (this.pdfWmBaseCacheKey === cacheKey && this.pdfWmBaseCanvas) {
      this.paintWatermarkLivePreview();
      return;
    }

    let sourceBytes = active.bytes;
    if (this.pdfWatermarkActionMode === 'remove' && this.pdfWmPreviewShowCleaned) {
      try {
        const cleaned = await removePdfWatermarks(active.bytes, {
          removeTaggedLayers: this.pdfWmRemoveTagged,
          removeWatermarkAnnotations: this.pdfWmRemoveAnnots,
          removeStampAnnotations: this.pdfWmRemoveStamps,
          removeMatchingXObjects: this.pdfWmRemoveXObjects,
          textMatch: this.pdfWmRemoveTextMatch,
        });
        if (seq !== this.pdfWmPreviewSeq) return;
        sourceBytes = cleaned.bytes;
        this.pdfWmPreviewRemovalStats = cleaned.stats;
        this.updateWatermarkPreviewFoot();
      } catch {
        // fallback to original bytes if preview cleaning fails
      }
    }

    let loadingTask: PDFDocumentLoadingTask | null = null;
    let doc: PDFDocumentProxy | null = null;
    try {
      const pdfjsLib = await loadPdfJs();
      loadingTask = pdfjsLib.getDocument({ data: sourceBytes.slice() });
      doc = await loadingTask.promise;
      if (seq !== this.pdfWmPreviewSeq) return;
      const page = await doc.getPage(pageNum);
      const baseVp = page.getViewport({ scale: 1 });
      const targetMaxW = 460;
      const scale = Math.max(0.45, Math.min(1.6, targetMaxW / Math.max(1, baseVp.width)));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const renderVp = page.getViewport({ scale: scale * dpr });

      const off = document.createElement('canvas');
      off.width = Math.max(1, Math.round(renderVp.width));
      off.height = Math.max(1, Math.round(renderVp.height));
      const ctx = off.getContext('2d');
      if (ctx) {
        await page.render({ canvas: off, canvasContext: ctx, viewport: renderVp }).promise;
      }
      if (seq !== this.pdfWmPreviewSeq) return;
      this.pdfWmBaseCacheKey = cacheKey;
      this.pdfWmBaseCanvas = off;
      this.pdfWmBasePageWidthPt = baseVp.width;
      this.pdfWmBasePageHeightPt = baseVp.height;
      this.paintWatermarkLivePreview();
    } catch {
      if (seq === this.pdfWmPreviewSeq) {
        this.pdfWmBaseCanvas = null;
        this.paintWatermarkLivePreview();
      }
    } finally {
      try {
        await doc?.cleanup();
        await loadingTask?.destroy();
      } catch {
        // ignore cleanup errors
      }
    }
  }

  private paintWatermarkLivePreview(): void {
    const canvas = this.stageEl.querySelector<HTMLCanvasElement>('#btPdfWmPreviewCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const baseW = this.pdfWmBasePageWidthPt || 595.28;
    const baseH = this.pdfWmBasePageHeightPt || 841.89;

    if (this.pdfWmBaseCanvas) {
      if (canvas.width !== this.pdfWmBaseCanvas.width || canvas.height !== this.pdfWmBaseCanvas.height) {
        canvas.width = this.pdfWmBaseCanvas.width;
        canvas.height = this.pdfWmBaseCanvas.height;
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(this.pdfWmBaseCanvas, 0, 0);
    } else {
      // Draw crisp A4 sample document sheet when no PDF is queued yet
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const displayW = 420;
      const displayH = Math.round((displayW * baseH) / baseW);
      const targetW = Math.round(displayW * dpr);
      const targetH = Math.round(displayH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const s = canvas.width / baseW;
      ctx.save();
      ctx.scale(s, s);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(48, 56, 220, 14);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(48, 82, 140, 8);
      ctx.fillStyle = '#cbd5e1';
      for (let row = 0; row < 16; row++) {
        const y = 126 + row * 36;
        const w = row % 4 === 3 ? 320 : 495;
        ctx.fillRect(48, y, w, 9);
      }
      ctx.restore();
    }

    if (this.pdfWatermarkActionMode === 'remove') return;

    const scale = canvas.width / baseW;
    const wmText = this.pdfWatermarkText.trim();
    const wantsText =
      (this.pdfWatermarkMode === 'text' || this.pdfWatermarkMode === 'both') && wmText.length > 0;
    const wantsImage =
      (this.pdfWatermarkMode === 'image' || this.pdfWatermarkMode === 'both') &&
      Boolean(this.pdfWatermarkImageBitmap);
    if (!wantsText && !wantsImage) return;

    // Respect page range preview indication if specified
    const active = this.getActiveWatermarkPreviewPdf();
    if (active && this.pdfWatermarkPageRange.trim()) {
      const targetPages = parsePageRanges(this.pdfWatermarkPageRange, active.pageCount);
      if (targetPages.length > 0 && !targetPages.includes(this.pdfWatermarkPreviewPage)) {
        return;
      }
    }

    ctx.save();
    ctx.scale(scale, scale);

    const fontFamily =
      this.pdfWatermarkFont === 'times'
        ? '"Times New Roman", Times, serif'
        : this.pdfWatermarkFont === 'courier'
          ? '"Courier New", Courier, monospace'
          : 'Helvetica, Arial, sans-serif';
    const fontSize = Math.max(12, Math.min(120, this.pdfWatermarkSize));
    ctx.font = `700 ${fontSize}px ${fontFamily}`;

    const textW = wantsText ? ctx.measureText(wmText).width : 0;
    const textH = wantsText ? fontSize * 0.72 : 0;

    const imgEl = this.pdfWatermarkImageBitmap;
    const imgW =
      wantsImage && imgEl
        ? Math.min(baseW * 0.9, Math.max(18, (baseW * this.pdfWatermarkImageScalePct) / 100))
        : 0;
    const imgH =
      wantsImage && imgEl
        ? imgW * ((imgEl.naturalHeight || 1) / Math.max(1, imgEl.naturalWidth || 1))
        : 0;

    const compositeW = Math.max(textW, imgW);
    const compositeH = wantsText && wantsImage ? imgH + textH + 14 : Math.max(textH, imgH);
    const placements = computeWatermarkPlacements(
      baseW,
      baseH,
      compositeW,
      compositeH,
      this.pdfWatermarkPosition,
      this.pdfWatermarkRotation,
      32,
      this.pdfWatermarkTileSpacing,
    );

    const radPdf = (this.pdfWatermarkRotation * Math.PI) / 180;
    const cos = Math.cos(radPdf);
    const sin = Math.sin(radPdf);

    ctx.globalAlpha = Math.max(0.05, Math.min(0.95, this.pdfWatermarkOpacity));
    ctx.fillStyle = this.pdfWatermarkColor || '#334155';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const pt of placements) {
      let imgCenterYOffset = 0;
      let textCenterYOffset = 0;
      if (wantsText && wantsImage) {
        imgCenterYOffset = (textH + 10) * 0.5;
        textCenterYOffset = -(imgH + 10) * 0.5;
      }

      if (wantsImage && imgEl) {
        const icx = pt.cx - imgCenterYOffset * sin;
        const icyPdf = pt.cy + imgCenterYOffset * cos;
        const icyCanvas = baseH - icyPdf;
        ctx.save();
        ctx.translate(icx, icyCanvas);
        ctx.rotate(-radPdf);
        ctx.drawImage(imgEl, -imgW / 2, -imgH / 2, imgW, imgH);
        ctx.restore();
      }

      if (wantsText) {
        const tcx = pt.cx - textCenterYOffset * sin;
        const tcyPdf = pt.cy + textCenterYOffset * cos;
        const tcyCanvas = baseH - tcyPdf;
        ctx.save();
        ctx.translate(tcx, tcyCanvas);
        ctx.rotate(-radPdf);
        ctx.fillText(wmText, 0, 0);
        ctx.restore();
      }
    }

    ctx.restore();
  }

  private async runPdfWatermarkApply(): Promise<void> {
    const targets = this.getWatermarkTargetPdfs();
    if (targets.length === 0) return;

    const totalInBytes = targets.reduce((sum, p) => sum + p.bytes.byteLength, 0);
    const isBatch = targets.length > 1;
    try {
      this.pdfToolBusy = true;
      this.render();
      this.startProgress(
        'pdf-tools',
        isBatch ? 'Batch Watermarking PDFs' : 'Applying PDF Watermark',
        `Processing ${targets.length} PDF file(s)...`,
        targets.length,
      );

      const results: Array<{ name: string; bytes: Uint8Array; pages: number }> = [];
      for (let i = 0; i < targets.length; i++) {
        const srcItem = targets[i];
        this.updateProgress({
          completedCount: i,
          percent: computeProgressPercent(i, targets.length, 5, isBatch ? 82 : 92),
          detail: `Watermarking ${srcItem.name}...`,
        });
        await this.yieldFrame();
        const pages = this.pdfWatermarkPageRange.trim()
          ? parsePageRanges(this.pdfWatermarkPageRange, srcItem.pageCount)
          : undefined;
        const res = await applyPdfWatermark(srcItem.bytes, {
          mode: this.pdfWatermarkMode,
          text: this.pdfWatermarkText,
          font: this.pdfWatermarkFont,
          fontSize: this.pdfWatermarkSize,
          colorHex: this.pdfWatermarkColor,
          opacity: this.pdfWatermarkOpacity,
          rotationDeg: this.pdfWatermarkRotation,
          position: this.pdfWatermarkPosition,
          tileSpacing: this.pdfWatermarkTileSpacing,
          imageBytes: this.pdfWatermarkImageBytes,
          imageMimeType: this.pdfWatermarkImageMime,
          imageScalePct: this.pdfWatermarkImageScalePct,
          pageNumbers1Based: pages,
          title: this.pdfMetaTitle,
          author: this.pdfMetaAuthor,
          stripMetadata: this.pdfStripMeta,
        });
        const protectedRes = await this.maybeProtectPdfBytes(res.bytes);
        const outName = `${stripFileExtension(srcItem.name)}-watermarked.pdf`;
        results.push({ name: outName, bytes: protectedRes.bytes, pages: res.pagesWatermarked });
      }

      if (results.length > 0) {
        this.pdfWmLastOutput = { name: results[0].name, bytes: results[0].bytes };
      }

      const secNote = this.pdfSecEnabled && hasEffectivePdfProtection(this.getPdfSecurityOptions()) ? ' · 128-bit protected' : '';
      if (isBatch) {
        this.updateProgress({
          completedCount: targets.length,
          percent: 86,
          detail: `Packaging ${results.length} watermarked PDFs into ZIP...`,
        });
        const zipBytes = await buildZipBytes(
          results.map((r) => ({ path: r.name, data: r.bytes })),
          6,
          (pct) => {
            this.updateProgress({ percent: computeProgressPercent(pct, 100, 86, 99) });
          },
        );
        const zipName = 'watermarked-pdfs-batch.zip';
        this.triggerDownload(zipName, zipBytes, 'application/zip');
        const summary = `${zipName} (${results.length} PDFs · ${formatFileSize(zipBytes.byteLength)}${secNote})`;
        this.appendConversionLog({
          suite: 'pdf-tools',
          operation: 'Batch PDF Watermark',
          sourceName: `${targets.length} PDF file(s)`,
          targetFormat: 'ZIP',
          inputBytes: totalInBytes,
          outputBytes: zipBytes.byteLength,
          itemCount: targets.length,
          status: 'success',
          detail: `${this.pdfWatermarkMode} · ${this.pdfWatermarkPosition} (${summary})`,
        });
        this.finishProgressSuccess('pdf-tools', 'Batch watermark complete', summary);
        this.setStatus(`Watermarked ${results.length} PDFs -> ${zipName}${secNote}`, 'ok');
      } else {
        const singleOut = results[0];
        this.triggerDownload(singleOut.name, singleOut.bytes, 'application/pdf');
        const summary = `${singleOut.name} (${computeSavingsLabel(targets[0].bytes.byteLength, singleOut.bytes.byteLength)}${secNote})`;
        this.appendConversionLog({
          suite: 'pdf-tools',
          operation: 'PDF Watermark',
          sourceName: targets[0].name,
          targetFormat: 'PDF',
          inputBytes: targets[0].bytes.byteLength,
          outputBytes: singleOut.bytes.byteLength,
          itemCount: singleOut.pages,
          status: 'success',
          detail: `${this.pdfWatermarkMode} · ${this.pdfWatermarkPosition} (${summary})`,
        });
        this.finishProgressSuccess('pdf-tools', 'Watermark applied', summary);
        this.setStatus(`Processed ${summary}`, 'ok');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appendConversionLog({
        suite: 'pdf-tools',
        operation: isBatch ? 'Batch PDF Watermark' : 'PDF Watermark',
        sourceName: isBatch ? `${targets.length} PDF file(s)` : targets[0].name,
        targetFormat: isBatch ? 'ZIP' : 'PDF',
        inputBytes: totalInBytes,
        outputBytes: 0,
        itemCount: targets.length,
        status: 'error',
        detail: msg,
      });
      this.finishProgressError('pdf-tools', 'Watermark failed', msg);
      this.setStatus(`Watermark failed: ${msg}`, 'error');
    } finally {
      this.pdfToolBusy = false;
      this.render();
    }
  }

  private async runPdfWatermarkRemoval(): Promise<void> {
    const targets = this.getWatermarkTargetPdfs();
    if (targets.length === 0) return;

    const totalInBytes = targets.reduce((sum, p) => sum + p.bytes.byteLength, 0);
    const isBatch = targets.length > 1;
    try {
      this.pdfToolBusy = true;
      this.render();
      this.startProgress(
        'pdf-tools',
        isBatch ? 'Batch Removing Watermarks' : 'Removing PDF Watermark',
        `Scanning ${targets.length} PDF file(s)...`,
        targets.length,
      );

      const results: Array<{ name: string; bytes: Uint8Array }> = [];
      const aggregate: WatermarkRemovalStats = {
        pagesScanned: 0,
        pagesModified: 0,
        markedBlocksRemoved: 0,
        annotationsRemoved: 0,
        xObjectsRemoved: 0,
        textBlocksRemoved: 0,
        totalRemoved: 0,
      };

      for (let i = 0; i < targets.length; i++) {
        const srcItem = targets[i];
        this.updateProgress({
          completedCount: i,
          percent: computeProgressPercent(i, targets.length, 5, isBatch ? 82 : 92),
          detail: `Cleaning ${srcItem.name}...`,
        });
        await this.yieldFrame();
        const res = await removePdfWatermarks(srcItem.bytes, {
          removeTaggedLayers: this.pdfWmRemoveTagged,
          removeWatermarkAnnotations: this.pdfWmRemoveAnnots,
          removeStampAnnotations: this.pdfWmRemoveStamps,
          removeMatchingXObjects: this.pdfWmRemoveXObjects,
          textMatch: this.pdfWmRemoveTextMatch,
        });
        aggregate.pagesScanned += res.stats.pagesScanned;
        aggregate.pagesModified += res.stats.pagesModified;
        aggregate.markedBlocksRemoved += res.stats.markedBlocksRemoved;
        aggregate.annotationsRemoved += res.stats.annotationsRemoved;
        aggregate.xObjectsRemoved += res.stats.xObjectsRemoved;
        aggregate.textBlocksRemoved += res.stats.textBlocksRemoved;
        aggregate.totalRemoved += res.stats.totalRemoved;
        const protectedRes = await this.maybeProtectPdfBytes(res.bytes);
        results.push({
          name: `${stripFileExtension(srcItem.name)}-cleaned.pdf`,
          bytes: protectedRes.bytes,
        });
      }

      this.pdfWmLastRemovalStats = aggregate;
      if (results.length > 0) {
        this.pdfWmLastOutput = { name: results[0].name, bytes: results[0].bytes };
      }

      const secNote = this.pdfSecEnabled && hasEffectivePdfProtection(this.getPdfSecurityOptions()) ? ' · 128-bit protected' : '';
      if (isBatch) {
        this.updateProgress({
          completedCount: targets.length,
          percent: 86,
          detail: `Packaging ${results.length} cleaned PDFs into ZIP...`,
        });
        const zipBytes = await buildZipBytes(
          results.map((r) => ({ path: r.name, data: r.bytes })),
          6,
          (pct) => {
            this.updateProgress({ percent: computeProgressPercent(pct, 100, 86, 99) });
          },
        );
        const zipName = 'watermark-removed-pdfs.zip';
        this.triggerDownload(zipName, zipBytes, 'application/zip');
        const summary = `${zipName} · ${aggregate.totalRemoved} watermark element(s) removed${secNote}`;
        this.appendConversionLog({
          suite: 'pdf-tools',
          operation: 'Batch Remove Watermark',
          sourceName: `${targets.length} PDF file(s)`,
          targetFormat: 'ZIP',
          inputBytes: totalInBytes,
          outputBytes: zipBytes.byteLength,
          itemCount: targets.length,
          status: 'success',
          detail: summary,
        });
        this.finishProgressSuccess('pdf-tools', 'Watermarks removed', summary);
        this.setStatus(`Removed ${aggregate.totalRemoved} watermark element(s) across ${targets.length} PDFs${secNote}.`, 'ok');
      } else {
        const singleOut = results[0];
        this.triggerDownload(singleOut.name, singleOut.bytes, 'application/pdf');
        const summary = `${singleOut.name} · ${aggregate.totalRemoved} removed (${formatFileSize(singleOut.bytes.byteLength)}${secNote})`;
        this.appendConversionLog({
          suite: 'pdf-tools',
          operation: 'Remove PDF Watermark',
          sourceName: targets[0].name,
          targetFormat: 'PDF',
          inputBytes: targets[0].bytes.byteLength,
          outputBytes: singleOut.bytes.byteLength,
          itemCount: targets[0].pageCount,
          status: 'success',
          detail: summary,
        });
        this.finishProgressSuccess('pdf-tools', 'Watermark removal complete', summary);
        this.setStatus(
          aggregate.totalRemoved > 0
            ? `Removed ${aggregate.totalRemoved} watermark element(s) -> ${singleOut.name}${secNote}`
            : `Scanned ${aggregate.pagesScanned} page(s); no matching watermark layers found -> ${singleOut.name}${secNote}`,
          'ok',
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appendConversionLog({
        suite: 'pdf-tools',
        operation: isBatch ? 'Batch Remove Watermark' : 'Remove PDF Watermark',
        sourceName: isBatch ? `${targets.length} PDF file(s)` : targets[0].name,
        targetFormat: isBatch ? 'ZIP' : 'PDF',
        inputBytes: totalInBytes,
        outputBytes: 0,
        itemCount: targets.length,
        status: 'error',
        detail: msg,
      });
      this.finishProgressError('pdf-tools', 'Removal failed', msg);
      this.setStatus(`Removal failed: ${msg}`, 'error');
    } finally {
      this.pdfToolBusy = false;
      this.render();
    }
  }

  private async runPdfProtectExport(): Promise<void> {
    const targets = this.getProtectTargetPdfs();
    const secOpts = this.getPdfSecurityOptions();
    if (targets.length === 0 || !hasEffectivePdfProtection(secOpts)) return;

    const totalInBytes = targets.reduce((sum, p) => sum + p.bytes.byteLength, 0);
    const isBatch = targets.length > 1;
    const summaryDesc = describePdfSecuritySummary(secOpts);
    try {
      this.pdfToolBusy = true;
      this.render();
      this.startProgress(
        'pdf-tools',
        isBatch ? 'Batch Encrypting PDFs' : 'Encrypting PDF',
        `Applying 128-bit RC4 protection to ${targets.length} PDF file(s)...`,
        targets.length,
      );

      const results: Array<{ name: string; bytes: Uint8Array; pages: number }> = [];
      for (let i = 0; i < targets.length; i++) {
        const srcItem = targets[i];
        this.updateProgress({
          completedCount: i,
          percent: computeProgressPercent(i, targets.length, 5, isBatch ? 82 : 92),
          detail: `Encrypting ${srcItem.name}...`,
        });
        await this.yieldFrame();
        const encrypted = await encryptPdfBytes(srcItem.bytes, secOpts);
        results.push({
          name: `${stripFileExtension(srcItem.name)}-protected.pdf`,
          bytes: encrypted.bytes,
          pages: srcItem.pageCount,
        });
      }

      if (results.length > 0) {
        this.pdfSecLastOutput = { name: results[0].name, bytes: results[0].bytes };
      }

      if (isBatch) {
        this.updateProgress({
          completedCount: targets.length,
          percent: 86,
          detail: `Packaging ${results.length} protected PDFs into ZIP...`,
        });
        const zipBytes = await buildZipBytes(
          results.map((r) => ({ path: r.name, data: r.bytes })),
          6,
          (pct) => {
            this.updateProgress({ percent: computeProgressPercent(pct, 100, 86, 99) });
          },
        );
        const zipName = 'protected-pdfs-batch.zip';
        this.triggerDownload(zipName, zipBytes, 'application/zip');
        this.appendConversionLog({
          suite: 'pdf-tools',
          operation: 'Batch Protect PDFs',
          sourceName: `${targets.length} PDF file(s)`,
          targetFormat: 'ZIP',
          inputBytes: totalInBytes,
          outputBytes: zipBytes.byteLength,
          itemCount: targets.length,
          status: 'success',
          detail: summaryDesc,
        });
        this.finishProgressSuccess('pdf-tools', 'Batch protection complete', `${zipName} (${results.length} PDFs)`);
        this.setStatus(`Encrypted ${results.length} PDFs -> ${zipName}`, 'ok');
      } else {
        const out = results[0];
        this.triggerDownload(out.name, out.bytes, 'application/pdf');
        this.appendConversionLog({
          suite: 'pdf-tools',
          operation: 'Protect PDF',
          sourceName: targets[0].name,
          targetFormat: 'PDF',
          inputBytes: targets[0].bytes.byteLength,
          outputBytes: out.bytes.byteLength,
          itemCount: out.pages,
          status: 'success',
          detail: summaryDesc,
        });
        this.finishProgressSuccess('pdf-tools', 'PDF protected', `${out.name} · ${summaryDesc}`);
        this.setStatus(`Protected ${out.name} (${summaryDesc}).`, 'ok');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appendConversionLog({
        suite: 'pdf-tools',
        operation: isBatch ? 'Batch Protect PDFs' : 'Protect PDF',
        sourceName: isBatch ? `${targets.length} PDF file(s)` : targets[0].name,
        targetFormat: isBatch ? 'ZIP' : 'PDF',
        inputBytes: totalInBytes,
        outputBytes: 0,
        itemCount: targets.length,
        status: 'error',
        detail: msg,
      });
      this.finishProgressError('pdf-tools', 'Encryption failed', msg);
      this.setStatus(`Encryption failed: ${msg}`, 'error');
    } finally {
      this.pdfToolBusy = false;
      this.render();
    }
  }

  private async exportPdfPagesAsImages(item: PdfQueueItem, rangeSpec: string): Promise<void> {
    let loadingTask: PDFDocumentLoadingTask | null = null;
    let doc: PDFDocumentProxy | null = null;
    try {
      const pdfjsLib = await loadPdfJs();
      this.pdfToolBusy = true;
      this.render();
      this.startProgress('pdf-tools', 'Rendering PDF pages', `Opening ${item.name}...`, 1);
      loadingTask = pdfjsLib.getDocument({ data: item.bytes.slice() });
      doc = await loadingTask.promise;
      const pages = rangeSpec ? parsePageRanges(rangeSpec, doc.numPages) : Array.from({ length: doc.numPages }, (_, i) => i + 1);
      if (pages.length === 0) throw new Error('No valid pages matched the specified range.');

      this.updateProgress({ totalCount: pages.length, completedCount: 0, percent: 8 });
      const ext = this.pdfToImgFormat === 'image/png' ? 'png' : 'jpg';
      const base = stripFileExtension(item.name);
      const renderedEntries: Array<{ path: string; data: Uint8Array }> = [];

      for (let i = 0; i < pages.length; i++) {
        const pageNum = pages[i];
        this.updateProgress({
          completedCount: i,
          percent: computeProgressPercent(i, pages.length, 8, 76),
          detail: `Rendering page ${pageNum} of ${doc.numPages}...`,
        });
        await this.yieldFrame();
        const page = await doc.getPage(pageNum);
        const viewport = page.getViewport({ scale: this.pdfToImgScale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d')!;
        if (this.pdfToImgFormat === 'image/jpeg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        const imgBytes = await this.canvasToBytes(canvas, this.pdfToImgFormat, 0.92);
        renderedEntries.push({
          path: `${base}-p${String(pageNum).padStart(3, '0')}.${ext}`,
          data: imgBytes,
        });
        this.updateProgress({
          completedCount: i + 1,
          percent: computeProgressPercent(i + 1, pages.length, 8, 76),
        });
      }

      if (renderedEntries.length === 1) {
        this.triggerDownload(renderedEntries[0].path, renderedEntries[0].data, this.pdfToImgFormat);
        const summary = `${renderedEntries[0].path} (${formatFileSize(renderedEntries[0].data.byteLength)})`;
        this.appendConversionLog({
          suite: 'pdf-tools',
          operation: 'PDF to Image',
          sourceName: item.name,
          targetFormat: ext.toUpperCase(),
          inputBytes: item.bytes.byteLength,
          outputBytes: renderedEntries[0].data.byteLength,
          itemCount: 1,
          status: 'success',
          detail: `Rendered 1 page at ${this.pdfToImgScale}x scale`,
        });
        this.finishProgressSuccess('pdf-tools', 'Page rendered', summary);
        this.setStatus(`Exported ${summary}.`, 'ok');
      } else {
        this.updateProgress({ detail: `Packaging ${base}-images.zip...`, percent: 78 });
        const zipBytes = await buildZipBytes(renderedEntries, 6, (pct) => {
          this.updateProgress({ percent: computeProgressPercent(pct, 100, 78, 99) });
        });
        this.triggerDownload(`${base}-images.zip`, zipBytes, 'application/zip');
        this.appendConversionLog({
          suite: 'pdf-tools',
          operation: 'PDF to Images ZIP',
          sourceName: item.name,
          targetFormat: 'ZIP',
          inputBytes: item.bytes.byteLength,
          outputBytes: zipBytes.byteLength,
          itemCount: renderedEntries.length,
          status: 'success',
          detail: `Rendered ${renderedEntries.length} ${ext.toUpperCase()} pages at ${this.pdfToImgScale}x`,
        });
        this.finishProgressSuccess('pdf-tools', 'Pages exported', `${renderedEntries.length} pages -> ${base}-images.zip`);
        this.setStatus(`Rendered ${renderedEntries.length} pages into ${base}-images.zip.`, 'ok');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appendConversionLog({
        suite: 'pdf-tools',
        operation: 'PDF to Image',
        sourceName: item.name,
        targetFormat: this.pdfToImgFormat === 'image/png' ? 'PNG' : 'JPG',
        inputBytes: item.bytes.byteLength,
        outputBytes: 0,
        itemCount: item.pageCount,
        status: 'error',
        detail: msg,
      });
      this.finishProgressError('pdf-tools', 'PDF render failed', msg);
      this.setStatus(`PDF render failed: ${msg}`, 'error');
    } finally {
      if (doc) await doc.cleanup();
      if (loadingTask) await loadingTask.destroy();
      this.pdfToolBusy = false;
      this.render();
    }
  }

  // ==================== 5. PDF READER ====================

  private async loadPdfIntoReader(name: string, bytes: Uint8Array, password?: string): Promise<void> {
    this.flushPdfStudy();
    this.cancelReaderOcr();
    this.readerOcrCache.clear();
    this.readerOcrStatus='';this.readerOcrStatusPage=0;
    this.readerOcrBatchStart=0;this.readerOcrBatchEnd=0;this.readerOcrBatchOpen=false;
    this.readerOcrBatchStatus='Select up to 10 pages to recognize in one run.';this.readerOcrBatchEngineStarts=0;
    this.readerStudy=emptyPdfStudyRecord();
    this.readerStudyKey=null;
    this.readerStudyStatus='Notes stay in this session.';
    this.readerPassageSeq++;
    this.readerPassageResults=[];
    this.readerPassageQuery='';
    this.readerPassageScope='page';
    this.readerPassageStatus='Find relevant text from this PDF without an AI service.';
    const generation=++this.readerLoadSeq;
    this.readerSearchSeq++;
    this.cancelReaderPaint();
    const previous=this.readerPdfTask;
    this.readerPdfTask=null;
    this.readerPdfDoc=null;
    this.readerPageTexts.clear();
    const valid=()=>!this.destroyed&&generation===this.readerLoadSeq;
    try {
      if(previous) await previous.destroy().catch(()=>{});
      const pdfjsLib = await loadPdfJs();
      if(!valid())return;
      const task = pdfjsLib.getDocument({ data: bytes.slice(), password });
      this.readerPdfTask = task;
      const doc = await task.promise;
      const perms = await doc.getPermissions().catch(() => null);
      if(!valid()){await task.destroy().catch(()=>{});return;}
      this.readerPanel=null;
      this.readerPendingLockedPdf = null;
      this.readerPdfName = name;
      this.readerPdfBytes = bytes;
      this.readerPdfDoc = doc;
      this.readerTotalPages = doc.numPages;
      this.readerPageNum = 1;
      this.readerRotation = 0;
      this.readerSearchQuery = '';
      this.readerSearchMatches = [];
      this.readerSearchMatchIdx = -1;
      this.readerPageTexts.clear();

      if (perms) {
        this.readerHasRestrictions = true;
        this.readerAllowPrint =
          perms.has(pdfjsLib.PermissionFlag.PRINT) || perms.has(pdfjsLib.PermissionFlag.PRINT_HIGH_QUALITY);
        this.readerAllowCopy = perms.has(pdfjsLib.PermissionFlag.COPY);
      } else {
        this.readerHasRestrictions = false;
        this.readerAllowPrint = true;
        this.readerAllowCopy = true;
      }

      // Password-protected or permission-restricted documents remain session-only.
      const key=(!password&&!this.readerHasRestrictions)?await pdfStudyStorageKey(bytes):null;
      if(!valid())return;
      if(key){
        try {
          this.readerStudy=parsePdfStudyRecord(localStorage.getItem(key),doc.numPages);
          this.readerStudyKey=key;
          this.readerPageNum=this.readerStudy.lastPage;
          this.readerStudyStatus='Notes and reading position saved on this device.';
        }catch{this.readerStudyStatus='Saved study data could not be opened. Notes are session-only; export before closing.';}
      }else this.readerStudyStatus='Session-only notes. Export before closing (protected PDF or local storage unavailable).';
      this.activeTool = 'pdf-reader';
      this.callbacks.onToolRouteChange?.('pdf-reader');
      const permNote = this.readerHasRestrictions
        ? ` · ${this.readerAllowPrint ? 'Print OK' : 'Print blocked'} · ${this.readerAllowCopy ? 'Copy OK' : 'Copy blocked'}`
        : '';
      this.setStatus(`Opened ${name} (${doc.numPages} pages${permNote}).`, 'ok');
      this.render();
    } catch (err) {
      if(!valid())return;
      const pwCode =
        err && typeof err === 'object' && 'code' in err ? Number((err as { code?: unknown }).code) : 0;
      const isPwErr =
        (err instanceof Error && err.name === 'PasswordException') || pwCode === 1 || pwCode === 2;
      if (isPwErr) {
        const wrongPassword = pwCode === 2 || Boolean(password && password.length > 0);
        this.readerPendingLockedPdf = { name, bytes, wrongPassword };
        this.activeTool = 'pdf-reader';
        this.callbacks.onToolRouteChange?.('pdf-reader');
        this.setStatus(
          wrongPassword
            ? `Incorrect password for "${name}". Please try again.`
            : `"${name}" is password protected. Enter the password to view.`,
          wrongPassword ? 'error' : 'neutral',
        );
        this.render();
        return;
      }
      this.setStatus(
        `Unable to open PDF "${name}": ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
      this.render();
    }
  }

  private renderPdfReaderStage(): void {
    if (this.readerPendingLockedPdf) {
      const locked = this.readerPendingLockedPdf;
      this.stageEl.innerHTML = `
        <div class="bt-empty-panel bt-reader-lock-card">
          <h3>Password-Protected PDF</h3>
          <p class="bt-muted-copy">${this.escapeHtml(locked.name)} requires an open password before pages can be decrypted and displayed.</p>
          ${locked.wrongPassword ? '<p class="bt-status-text is-err">Incorrect password. Check your user or owner password and try again.</p>' : ''}
          <form class="bt-reader-lock-form" id="btReaderUnlockForm">
            <input
              type="password"
              id="btReaderUnlockInp"
              class="bt-input"
              placeholder="Enter PDF password"
              autocomplete="current-password"
              required
            />
            <div class="bt-row-btns">
              <button type="submit" class="bt-primary-btn">Unlock PDF</button>
              <button type="button" class="bt-ghost-btn" id="btReaderUnlockCancelBtn">Open Another PDF</button>
            </div>
          </form>
        </div>
      `;
      const unlockInp = this.stageEl.querySelector<HTMLInputElement>('#btReaderUnlockInp');
      unlockInp?.focus();
      this.stageEl.querySelector('#btReaderUnlockForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const pw = unlockInp?.value ?? '';
        void this.loadPdfIntoReader(locked.name, locked.bytes, pw);
      });
      this.stageEl.querySelector('#btReaderUnlockCancelBtn')?.addEventListener('click', () => {
        this.readerPendingLockedPdf = null;
        this.triggerFilePickerForActiveTool();
      });
      return;
    }

    if (!this.readerPdfDoc) {
      this.stageEl.innerHTML = `
        <div class="bt-empty-panel">
          <h3>PDF Document Reader</h3>
          <p>Drop any .pdf file here to read with HiDPI crisp rendering, thumbnails sidebar, Paper/Sepia/Night themes, text search, and plain text extraction.</p>
          <button type="button" class="bt-primary-btn" id="btReaderPickBtn">Open PDF File</button>
        </div>
      `;
      this.stageEl.querySelector('#btReaderPickBtn')?.addEventListener('click', () => {
        this.triggerFilePickerForActiveTool();
      });
      return;
    }

    const matchBadge =
      this.readerSearchQuery.trim() && this.readerSearchMatches.length > 0
        ? `${this.readerSearchMatchIdx + 1}/${this.readerSearchMatches.length} pages`
        : this.readerSearchQuery.trim()
          ? '0 matches'
          : '';

    if(this.readerOcrJob&&!this.readerOcrJob.batch&&this.readerOcrJob.page!==this.readerPageNum)this.cancelReaderOcr();
    if(this.readerStudy.lastPage!==this.readerPageNum){
      this.readerStudy.lastPage=this.readerPageNum;
      this.readerStudyDirty=true;
      this.flushPdfStudy();
    }
    this.stageEl.innerHTML = `
      <div class="bt-reader-shell is-theme-${this.readerTheme}">
        <div class="bt-reader-toolbar">
          <div class="bt-reader-titleline">
            <div><strong class="bt-reader-filename" title="${this.escapeHtml(this.readerPdfName)}">${this.escapeHtml(this.readerPdfName)}</strong><small>Page ${this.readerPageNum} of ${this.readerTotalPages} · local file</small></div>
            <button type="button" class="bt-mini-btn" id="btReaderOpenAnother">Open PDF</button>
          </div>
          <div class="bt-reader-primary">          <div class="bt-row-btns">

            <button type="button" class="bt-mini-btn" id="btReaderPrevBtn" ${this.readerPageNum <= 1 ? 'disabled' : ''}>Prev</button>
            <form class="bt-page-jump" id="btReaderJumpForm">
              <input type="number" id="btReaderPageInp" aria-label="Page number" class="bt-input bt-input-xs bt-tabular" min="1" max="${this.readerTotalPages}" value="${this.readerPageNum}" />
              <span class="bt-tabular">/ ${this.readerTotalPages}</span>
            </form>
            <button type="button" class="bt-mini-btn" id="btReaderNextBtn" ${this.readerPageNum >= this.readerTotalPages ? 'disabled' : ''}>Next</button>
          </div>


            <div class="bt-row-btns bt-reader-actions">
              <button type="button" class="bt-mini-btn ${this.readerShowThumbs?'is-active':''}" id="btReaderThumbToggle" aria-pressed="${this.readerShowThumbs}">Pages</button>
              <button type="button" class="bt-mini-btn" data-reader-panel="search" aria-expanded="${this.readerPanel==='search'}">Find</button>
              <button type="button" class="bt-mini-btn" data-reader-panel="study" aria-expanded="${this.readerPanel==='study'}">Study</button>
              <button type="button" class="bt-mini-btn bt-reader-ask" data-reader-panel="ai" aria-expanded="${this.readerPanel==='ai'}">Ask AI</button>
              <button type="button" class="bt-mini-btn" data-reader-panel="more" aria-expanded="${this.readerPanel==='more'}">More</button>
            </div>
          </div>
          <section class="bt-reader-options" data-reader-options="search" ${this.readerPanel==='search'?'':'hidden'}>          <form class="bt-row-btns" id="btReaderSearchForm">
            <input
              type="search"
              id="btReaderSearchInp"
              class="bt-input bt-input-sm"
              placeholder="Find text in PDF..."
              value="${this.escapeHtml(this.readerSearchQuery)}"
            />
            <button type="submit" class="bt-mini-btn">Find</button>
            ${matchBadge ? `<span class="bt-tabular bt-match-info">${matchBadge}</span>` : ''}
            ${
              this.readerSearchMatches.length > 1
                ? '<button type="button" class="bt-mini-btn" id="btReaderNextMatchBtn">Next Hit</button>'
                : ''
            }
          </form>

</section>
          <section class="bt-reader-options" data-reader-options="more" ${this.readerPanel==='more'?'':'hidden'}>          <div class="bt-row-btns">
            <select id="btReaderZoomSel" aria-label="PDF zoom" class="bt-input bt-input-sm">
              <option value="fit" ${this.readerZoom === 'fit' ? 'selected' : ''}>Fit Width</option>
              <option value="0.75" ${this.readerZoom === 0.75 ? 'selected' : ''}>75%</option>
              <option value="1" ${this.readerZoom === 1 ? 'selected' : ''}>100%</option>
              <option value="1.25" ${this.readerZoom === 1.25 ? 'selected' : ''}>125%</option>
              <option value="1.5" ${this.readerZoom === 1.5 ? 'selected' : ''}>150%</option>
              <option value="2" ${this.readerZoom === 2 ? 'selected' : ''}>200%</option>
            </select>
            <button type="button" class="bt-mini-btn" id="btReaderRotBtn">Rotate</button>
            <select id="btReaderThemeSel" class="bt-input bt-input-sm">
              <option value="paper" ${this.readerTheme === 'paper' ? 'selected' : ''}>Paper</option>
              <option value="sepia" ${this.readerTheme === 'sepia' ? 'selected' : ''}>Sepia</option>
              <option value="night" ${this.readerTheme === 'night' ? 'selected' : ''}>Night</option>
            </select>
          </div>

<div class="bt-row-btns">            ${
              this.readerHasRestrictions
                ? `<span class="bt-match-info bt-tabular">${this.readerAllowPrint ? 'Print OK' : 'No Print'} · ${this.readerAllowCopy ? 'Copy OK' : 'No Copy'}</span>`
                : ''
            }
            <button type="button" class="bt-mini-btn" id="btReaderCopyTxtBtn" ${!this.readerAllowCopy ? 'disabled title="Text copying is restricted by PDF permissions"' : ''}>Copy Page Text</button>
            <button type="button" class="bt-mini-btn" id="btReaderExportTxtBtn" ${!this.readerAllowCopy ? 'disabled title="Text extraction is restricted by PDF permissions"' : ''}>Export .txt</button>
            <button type="button" class="bt-mini-btn" id="btReaderToToolkitBtn">PDF Toolkit</button>
</div></section>
          <section class="bt-reader-options" data-reader-options="ai" ${this.readerPanel==='ai'?'':'hidden'}>
            <p>Choose what to share, open your assistant, then review and send.</p><div class="bt-row-btns">            <label class="bt-reader-share-scope">Share <select id="btReaderAiScope" class="bt-input bt-input-sm" aria-label="PDF text to share with AI"><option value="page" ${this.readerAiScope === 'page' ? 'selected' : ''}>Current page</option><option value="document" ${this.readerAiScope === 'document' ? 'selected' : ''}>Document text (limited)</option></select></label>
            <button type="button" class="bt-mini-btn" data-ai-assistant="ChatGPT" ${!this.readerAllowCopy ? 'disabled title="Text sharing is restricted by PDF permissions"' : ''}>Ask ChatGPT</button>
            <button type="button" class="bt-mini-btn" data-ai-assistant="Gemini" ${!this.readerAllowCopy ? 'disabled title="Text sharing is restricted by PDF permissions"' : ''}>Ask Gemini</button>
            <button type="button" class="bt-mini-btn" data-ai-assistant="Copilot" ${!this.readerAllowCopy ? 'disabled title="Text sharing is restricted by PDF permissions"' : ''}>Ask Copilot</button>
            <button type="button" class="bt-mini-btn" id="btReaderShareSelectionBtn" ${!this.readerAllowCopy ? 'disabled title="Text sharing is restricted by PDF permissions"' : ''}>Copy for AI</button>
            <details class="bt-ai-help"><summary>How AI sharing works</summary><p>Choose the current page or document text. Ask prepares that text for the bridge or copies it. Long documents are truncated; recognize scanned pages in Study before sharing. Open your assistant, insert or paste the text, then review and send. Sign-in and free-tier limits depend on the provider.</p><p><a href="https://chatgpt.com/" target="_blank" rel="noopener noreferrer">Open ChatGPT</a> · <a href="https://gemini.google.com/" target="_blank" rel="noopener noreferrer">Open Gemini</a> · <a href="https://copilot.microsoft.com/" target="_blank" rel="noopener noreferrer">Open Copilot</a></p></details>
          </div>
</section>
        </div>

        <div class="bt-reader-body">
          ${
            this.readerShowThumbs
              ? `<aside class="bt-reader-thumbs" id="btReaderThumbsList" aria-label="Nearby PDF pages"><small>Nearby pages · jump to any page above</small>
                  ${readerThumbnailPages(this.readerPageNum, this.readerTotalPages)
                    .map(
                      (p) => `
                    <button type="button" class="bt-thumb-btn ${p === this.readerPageNum ? 'is-active' : ''}" data-thumb-page="${p}">
                      <canvas class="bt-thumb-canvas" data-thumb-canvas="${p}"></canvas>
                      <span class="bt-tabular">Page ${p}</span>
                    </button>
                  `,
                    )
                    .join('')}
                </aside>`
              : ''
          }
          <div class="bt-reader-viewport" id="btReaderViewport">
            <canvas id="btReaderCanvas" class="bt-reader-canvas"></canvas>
          </div>
          <aside class="bt-reader-study" data-reader-options="study" ${this.readerPanel==='study'?'':'hidden'} aria-label="PDF study notes">
            <div class="bt-study-heading"><strong>Page ${this.readerPageNum} notes</strong><button type="button" class="bt-mini-btn" id="btStudyBookmark" aria-pressed="${this.readerStudy.bookmarks.includes(this.readerPageNum)}">${this.readerStudy.bookmarks.includes(this.readerPageNum)?'Bookmarked':'Bookmark'}</button></div>
            <textarea id="btStudyNote" maxlength="${MAX_NOTE_LENGTH}" placeholder="Write what you learned…" aria-label="Notes for current page">${this.escapeHtml(this.readerStudy.notes.find(n=>n.page===this.readerPageNum)?.text??'')}</textarea>
            <small id="btStudyStatus" role="status">${this.escapeHtml(this.readerStudyStatus)}</small>
            <div class="bt-study-bookmarks" id="btStudyBookmarks">${this.renderPdfStudyBookmarks()}</div>
            <button type="button" class="bt-mini-btn" id="btStudyExport">Export notes (.txt)</button>
            <hr>
            <section id="btStudyOcr" class="bt-study-ocr">${this.renderPdfOcrMarkup()}</section>
            <hr>
            <strong>Find relevant passages</strong>
            <p class="bt-muted-copy">Local text matching, not an AI-generated answer. No document is uploaded.</p>
            <form id="btStudyPassageForm" class="bt-study-passage-form">
              <input id="btStudyQuery" type="search" maxlength="240" aria-label="Question or topic" placeholder="Question or topic" value="${this.escapeHtml(this.readerPassageQuery)}" ${!this.readerAllowCopy?'disabled':''}>
              <div class="bt-row-btns"><select id="btStudyScope" aria-label="Pages to search" ${!this.readerAllowCopy?'disabled':''}><option value="page" ${this.readerPassageScope==='page'?'selected':''}>Current page</option><option value="nearby" ${this.readerPassageScope==='nearby'?'selected':''}>Nearby 50 pages</option></select><button type="submit" class="bt-mini-btn" ${!this.readerAllowCopy?'disabled':''}>Find</button></div>
            </form>
            <div id="btStudyPassages" class="bt-study-passages" aria-live="polite">${this.renderPdfPassages()}</div>
          </aside>
        </div>
      </div>
    `;

    this.bindPdfReaderEvents();
    void this.renderCurrentPdfPage();
    if (this.readerShowThumbs) {
      void this.renderPdfThumbnails();
    }
  }

  private async renderOrgThumbnails(): Promise<void> {
    if (!this.pdfSingleItem || this.activeTool !== 'pdf-tools' || this.pdfToolMode !== 'organize') return;
    const canvases = this.stageEl.querySelectorAll<HTMLCanvasElement>('[data-org-thumb-idx]');
    if (canvases.length === 0) return;

    let loadingTask: PDFDocumentLoadingTask | null = null;
    let doc: PDFDocumentProxy | null = null;
    try {
      const pdfjsLib = await loadPdfJs();
      loadingTask = pdfjsLib.getDocument({ data: this.pdfSingleItem.bytes.slice() });
      doc = await loadingTask.promise;
      for (const canvas of canvases) {
        if (this.destroyed || this.activeTool !== 'pdf-tools' || this.pdfToolMode !== 'organize') break;
        const origIdx = Number(canvas.dataset.orgThumbOrig);
        const rotDelta = Number(canvas.dataset.orgThumbRot) || 0;
        if (Number.isNaN(origIdx)) continue;
        try {
          const page = await doc.getPage(origIdx + 1);
          const baseVp = page.getViewport({ scale: 1 });
          const targetW = 140;
          const scale = targetW / baseVp.width;
          const vp = page.getViewport({ scale, rotation: rotDelta });
          canvas.width = Math.max(1, Math.round(vp.width));
          canvas.height = Math.max(1, Math.round(vp.height));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
          }
        } catch {
          // skip failed thumbnail
        }
      }
    } catch {
      // skip loading error
    } finally {
      if (doc) await doc.cleanup();
      if (loadingTask) await loadingTask.destroy();
    }
  }

  private renderPdfOcrMarkup():string{
    if(!this.readerAllowCopy)return '<strong>Scanned page OCR</strong><p>Text extraction is restricted by this PDF.</p>';
    const result=this.readerOcrCache.get(this.readerPageNum);
    const busy=this.readerOcrJob!==null;
    const batch=this.readerOcrJob?.batch===true;
    const status=this.readerOcrStatusPage===this.readerPageNum?this.readerOcrStatus:result?'Recognized text is available. Review it before use.':'Recognize printed text from this page on your device.';
    const start=this.readerOcrBatchStart||this.readerPageNum;
    const end=this.readerOcrBatchEnd||Math.min(this.readerTotalPages,start+4);
    const pages=this.readerOcrCache.pages();
    return `<strong>Scanned page OCR</strong><p>Printed English / বাংলা · runs on your device. Review results; handwriting and formula OCR are not supported.</p>
      <div class="bt-row-btns"><select id="btOcrLanguage" aria-label="OCR language" ${busy?'disabled':''}>
      <option value="eng" ${this.readerOcrLanguage==='eng'?'selected':''}>English</option>
      <option value="ben" ${this.readerOcrLanguage==='ben'?'selected':''}>বাংলা</option>
      <option value="eng+ben" ${this.readerOcrLanguage==='eng+ben'?'selected':''}>English + বাংলা</option></select>
      <button type="button" class="bt-mini-btn" data-ocr-action="recognize" ${busy?'disabled':''}>${result?'Recognize again':'Recognize page'}</button>
      ${busy?'<button type="button" class="bt-mini-btn" data-ocr-action="cancel">Cancel</button>':''}</div>
      <small id="btOcrStatus" role="status">${this.escapeHtml(batch?'Page range recognition is running.':status)}</small>
      <details id="btOcrBatchDetails" ${this.readerOcrBatchOpen||batch?'open':''}>
        <summary>Recognize page range</summary>
        <div class="bt-ocr-range"><label>From <input id="btOcrBatchStart" type="number" min="1" max="${this.readerTotalPages}" value="${start}" ${busy?'disabled':''}></label><label>To <input id="btOcrBatchEnd" type="number" min="1" max="${this.readerTotalPages}" value="${end}" ${busy?'disabled':''}></label></div>
        <label class="bt-ocr-skip"><input type="checkbox" id="btOcrSkipNative" ${this.readerOcrSkipNative?'checked':''} ${busy?'disabled':''}> Skip pages with embedded text</label>
        <button type="button" class="bt-mini-btn" data-ocr-action="batch" ${busy?'disabled':''}>Recognize range (max ${PDF_OCR_MAX_BATCH_PAGES})</button>
        <small id="btOcrBatchStatus" data-engine-starts="${this.readerOcrBatchEngineStarts}" role="status">${this.escapeHtml(this.readerOcrBatchStatus)}</small>
        <p>Already recognized pages are kept. Cancel preserves finished pages. OCR text is session-only (up to 12 recent pages / 500,000 characters); export before closing.</p>
      </details>
      ${pages.length?`<div class="bt-study-bookmarks" aria-label="Recognized pages">${pages.map(p=>`<button type="button" class="bt-mini-btn" data-study-page="${p}">OCR p.${p}</button>`).join('')}</div><button type="button" class="bt-mini-btn" data-ocr-action="export" ${busy?'disabled':''}>Export recognized pages</button>`:''}
      ${result?`<label for="btOcrText">Recognized text · original engine confidence ${Math.round(result.confidence)}%</label><textarea id="btOcrText" maxlength="100000" aria-label="Review recognized text" ${busy?'readonly':''}>${this.escapeHtml(result.text)}</textarea><button type="button" class="bt-mini-btn" data-ocr-action="apply" ${busy?'disabled':''}>Use reviewed text</button><small>Edits are kept automatically in this session. Export before closing.</small>`:''}`;
  }

  private refreshReaderOcr():void{
    const region=this.stageEl.querySelector('#btStudyOcr');
    if(region){
      region.innerHTML=this.renderPdfOcrMarkup();
      region.querySelector<HTMLDetailsElement>('#btOcrBatchDetails')?.addEventListener('toggle',e=>{
        const details=e.currentTarget as HTMLDetailsElement;
        if(details.isConnected)this.readerOcrBatchOpen=details.open;
      });
    }
  }

  private cancelReaderOcr():void{
    const job=this.readerOcrJob;
    if(!job)return;
    this.readerOcrJob=null;job.controller.abort();
    this.readerOcrRenderTask?.cancel();this.readerOcrRenderTask=null;
    if(job.batch)this.readerOcrBatchStatus=`Canceled · ${job.completed}/${job.total} pages completed. ${job.recognized} recognized, ${job.skipped} skipped, ${job.empty} without readable text. Finished pages kept.`;
    this.readerOcrStatusPage=job.page;this.readerOcrStatus='Recognition canceled.';
    if(!this.destroyed)this.refreshReaderOcr();
  }

  private async rasterReaderOcrPage(doc:PDFDocumentProxy,pageNum:number,rotation:number,valid:()=>boolean):Promise<ArrayBuffer|null>{
    let canvas:HTMLCanvasElement|null=null;
    try{
      const page=await doc.getPage(pageNum);
      if(!valid())return null;
      const rotate=(page.rotate+rotation)%360;
      const base=page.getViewport({scale:1,rotation:rotate});
      const vp=page.getViewport({scale:pdfOcrRasterScale(base.width,base.height),rotation:rotate});
      canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.floor(vp.width));canvas.height=Math.max(1,Math.floor(vp.height));
      const ctx=canvas.getContext('2d');if(!ctx)throw Error('PDF raster unavailable');
      const task=page.render({canvas,canvasContext:ctx,viewport:vp,background:'#ffffff'});
      this.readerOcrRenderTask=task;
      try{await task.promise;}finally{if(this.readerOcrRenderTask===task)this.readerOcrRenderTask=null;}
      if(!valid())return null;
      const blob=await new Promise<Blob|null>(resolve=>canvas!.toBlob(resolve,'image/png'));
      if(!valid())return null;
      if(!blob)throw Error('Could not prepare page image');
      return await blob.arrayBuffer();
    }finally{if(canvas)canvas.width=canvas.height=1;}
  }

  private async runReaderOcr(range?:number[]):Promise<void>{
    const doc=this.readerPdfDoc;
    if(!doc||!this.readerAllowCopy||this.readerOcrJob)return;
    const pages=range??[this.readerPageNum],batch=range!==undefined;
    if(!pages.length||pages.length>PDF_OCR_MAX_BATCH_PAGES)return;
    const rotation=this.readerRotation,language=this.readerOcrLanguage,skipNative=this.readerOcrSkipNative;
    const controller=new AbortController();
    const job={doc,page:pages[0],controller,batch,completed:0,total:pages.length,recognized:0,skipped:0,empty:0,engineStarts:0};
    this.readerOcrJob=job;
    if(batch){this.readerOcrBatchOpen=true;this.readerOcrBatchStatus=`Preparing ${pages.length} pages…`;this.readerOcrBatchEngineStarts=0;}
    this.readerOcrStatusPage=job.page;this.readerOcrStatus='Preparing page image…';this.refreshReaderOcr();
    const valid=()=>!this.destroyed&&this.readerOcrJob===job&&this.readerPdfDoc===doc&&(batch||this.readerPageNum===job.page)&&!controller.signal.aborted&&this.readerAllowCopy;
    let session:PdfOcrWorkerSession|null=null;
    const progress=(status:string)=>{
      if(!valid())return;
      if(batch){
        this.readerOcrBatchStatus=`${job.completed}/${job.total} complete · page ${job.page}: ${status}`;
        const el=this.stageEl.querySelector<HTMLElement>('#btOcrBatchStatus');if(el){el.textContent=this.readerOcrBatchStatus;el.dataset.engineStarts=String(job.engineStarts);}
      }else{
        this.readerOcrStatus=status;
        const el=this.stageEl.querySelector('#btOcrStatus');if(el)el.textContent=status;
      }
    };
    try{
      for(const pageNum of pages){
        if(!valid())return;
        job.page=pageNum;progress('Checking page…');
        if(batch){
          const cached=this.readerOcrCache.get(pageNum);
          const native=skipNative&&!cached?await this.extractNativePageTextCached(pageNum):'';
          if(!valid())return;
          if(cached||native.trim()){job.skipped++;job.completed++;progress(cached?'Already recognized':'Embedded text available');continue;}
        }
        progress('Preparing page image…');
        const bytes=await this.rasterReaderOcrPage(doc,pageNum,rotation,valid);
        if(!bytes||!valid())return;
        if(!session)session=createPdfOcrSession(language,controller.signal,(status,value)=>{
          if(!valid())return;
          if(status==='engine ready'){job.engineStarts++;if(batch)this.readerOcrBatchEngineStarts=job.engineStarts;}
          const percent=Number.isFinite(value)?` ${Math.round(Math.max(0,Math.min(1,value))*100)}%`:'';
          progress(status+percent);
        });
        const result=await session.recognize(bytes);
        if(!valid())return;
        job.completed++;
        if(result.text.trim()){
          job.recognized++;
          this.readerOcrCache.set(pageNum,{...result,text:result.text.trim()});
          this.readerPassageSeq++;this.readerPassageResults=[];this.readerPassageStatus='Recognized pages are ready. Find relevant passages now.';
          if(!batch)this.readerOcrStatus='Recognition complete. Review the text before using it.';
        }else{
          job.empty++;
          if(!batch)this.readerOcrStatus='No readable printed text recognized. Try the correct language or a clearer scan.';
        }
        if(batch){progress('Done');this.refreshReaderOcr();this.refreshPdfStudyResults();}
      }
      if(batch){
        this.readerOcrBatchStatus=`Complete · ${job.completed}/${job.total} pages. ${job.recognized} recognized, ${job.skipped} skipped, ${job.empty} without readable text. Review or export OCR pages.`;
        this.readerOcrStatus='Range complete. Review recognized text before use.';this.readerOcrStatusPage=this.readerPageNum;
      }
    }catch(error){
      if(valid()){
        const message=error instanceof Error?error.message:'Local recognition failed.';
        if(batch)this.readerOcrBatchStatus=`Stopped at page ${job.page}: ${message} · ${job.completed}/${job.total} completed. Finished pages kept.`;
        else this.readerOcrStatus=message;
      }
    }finally{
      session?.close();
      if(this.readerOcrJob===job){this.readerOcrJob=null;this.refreshReaderOcr();this.refreshPdfStudyResults();}
    }
  }

  private flushPdfStudy():void{
    if(this.readerStudyTimer!==null){window.clearTimeout(this.readerStudyTimer);this.readerStudyTimer=null;}
    if(!this.readerStudyDirty)return;
    this.readerStudyDirty=false;
    if(this.readerStudyKey){
      try{
        localStorage.setItem(this.readerStudyKey,JSON.stringify(this.readerStudy));
        this.readerStudyStatus='Saved on this device.';
      }catch{
        this.readerStudyKey=null;
        this.readerStudyStatus='Local storage is full or blocked. Notes remain in this session; export before closing.';
      }
    }
    const status=this.stageEl.querySelector<HTMLElement>('#btStudyStatus');
    if(status)status.textContent=this.readerStudyStatus;
  }

  private renderPdfStudyBookmarks():string{
    const pages=[...new Set([...this.readerStudy.bookmarks,...this.readerStudy.notes.map(n=>n.page)])].sort((a,b)=>a-b);
    return pages.length?pages.map(p=>`<button type="button" class="bt-mini-btn" data-study-page="${p}">${this.readerStudy.bookmarks.includes(p)?'★ ':''}Page ${p}${this.readerStudy.notes.some(n=>n.page===p)?' · note':''}</button>`).join(''):'<small>No saved pages yet.</small>';
  }

  private renderPdfPassages():string{
    if(!this.readerAllowCopy)return '<small>Text extraction is restricted by this PDF.</small>';
    return `<small>${this.escapeHtml(this.readerPassageStatus)}</small>`+this.readerPassageResults.map(r=>`<button type="button" class="bt-study-passage" data-study-page="${r.page}"><strong>Page ${r.page}${this.readerOcrCache.get(r.page)?' · OCR':''}</strong><span>${this.escapeHtml(r.text)}</span></button>`).join('');
  }

  private refreshPdfStudyResults():void{
    const b=this.stageEl.querySelector('#btStudyBookmarks');
    if(b)b.innerHTML=this.renderPdfStudyBookmarks();
    const p=this.stageEl.querySelector('#btStudyPassages');
    if(p)p.innerHTML=this.renderPdfPassages();
  }

  private keepReaderOcrEdit(text:string,reviewed:boolean):void{
    if(!this.readerAllowCopy||this.readerOcrJob||!this.readerOcrCache.updateText(this.readerPageNum,text))return;
    this.readerOcrStatus=reviewed?'Reviewed text is ready for local search and copy.':'Edits kept in this session. Review against the original page before use.';
    this.readerOcrStatusPage=this.readerPageNum;
    const status=this.stageEl.querySelector('#btOcrStatus');if(status)status.textContent=this.readerOcrStatus;
    this.readerPassageSeq++;this.readerPassageResults=[];this.readerPassageStatus='Press Find to search updated text.';
    this.refreshPdfStudyResults();
  }

  private bindPdfStudyEvents():void{
    const note=this.stageEl.querySelector<HTMLTextAreaElement>('#btStudyNote');
    note?.addEventListener('input',()=>{
      const status=this.stageEl.querySelector<HTMLElement>('#btStudyStatus');
      if(!updatePdfStudyNote(this.readerStudy,this.readerPageNum,note.value,this.readerTotalPages)){
        if(status)status.textContent='Note limit reached. Shorten notes or export them; this edit is not saved.';
        return;
      }
      this.readerStudyDirty=true;
      if(status)status.textContent=this.readerStudyKey?'Saving…':'Notes are session-only. Export before closing.';
      if(this.readerStudyTimer!==null)window.clearTimeout(this.readerStudyTimer);
      this.readerStudyTimer=window.setTimeout(()=>this.flushPdfStudy(),300);
      const bookmarks=this.stageEl.querySelector('#btStudyBookmarks');
      if(bookmarks)bookmarks.innerHTML=this.renderPdfStudyBookmarks();
    });
    this.stageEl.querySelector<HTMLButtonElement>('#btStudyBookmark')?.addEventListener('click',e=>{
      if(!togglePdfStudyBookmark(this.readerStudy,this.readerPageNum,this.readerTotalPages)){
        this.setStatus('Bookmark limit reached. Remove a bookmark first.','error');return;
      }
      this.readerStudyDirty=true;this.flushPdfStudy();
      const button=e.currentTarget as HTMLButtonElement;
      const marked=this.readerStudy.bookmarks.includes(this.readerPageNum);
      button.setAttribute('aria-pressed',String(marked));button.textContent=marked?'Bookmarked':'Bookmark';
      this.refreshPdfStudyResults();
    });
    this.stageEl.querySelector('#btStudyExport')?.addEventListener('click',()=>{
      this.flushPdfStudy();
      this.triggerDownload(`${stripFileExtension(this.readerPdfName)}-notes.txt`,new TextEncoder().encode(exportPdfStudyNotes(this.readerPdfName,this.readerStudy)),'text/plain;charset=utf-8');
    });
    // Delegate input: OCR markup gets rebuilt after recognition or navigation.
    this.stageEl.querySelector('.bt-reader-study')?.addEventListener('input',e=>{
      const target=e.target;
      if(target instanceof HTMLTextAreaElement&&target.id==='btOcrText')this.keepReaderOcrEdit(target.value,false);
    });
    this.stageEl.querySelector('.bt-reader-study')?.addEventListener('click',e=>{
      const action=(e.target as HTMLElement).closest<HTMLElement>('[data-ocr-action]')?.dataset.ocrAction;
      if(action==='recognize'){
        if(this.readerOcrCache.get(this.readerPageNum)&&!window.confirm('Replace the recognized text and any edits for this page? Export your text first if you want to keep it.'))return;
        void this.runReaderOcr();return;
      }
      if(action==='batch'){
        const start=Number(this.stageEl.querySelector<HTMLInputElement>('#btOcrBatchStart')?.value);
        const end=Number(this.stageEl.querySelector<HTMLInputElement>('#btOcrBatchEnd')?.value);
        const pages=pdfOcrPageRange(start,end,this.readerTotalPages);
        if(!pages){this.readerOcrBatchStatus=`Enter a valid range of 1–${PDF_OCR_MAX_BATCH_PAGES} pages.`;this.refreshReaderOcr();return;}
        this.readerOcrBatchStart=start;this.readerOcrBatchEnd=end;void this.runReaderOcr(pages);return;
      }
      if(action==='export'){
        this.triggerDownload(`${stripFileExtension(this.readerPdfName)}-recognized-pages.txt`,new TextEncoder().encode(this.readerOcrCache.exportText()),'text/plain;charset=utf-8');return;
      }
      if(action==='cancel'){this.cancelReaderOcr();return;}
      if(action==='apply'){
        const text=this.stageEl.querySelector<HTMLTextAreaElement>('#btOcrText')?.value??'';
        this.keepReaderOcrEdit(text,true);
        return;
      }
      const target=(e.target as HTMLElement).closest<HTMLButtonElement>('[data-study-page]');
      if(!target)return;
      const page=Number(target.dataset.studyPage);
      if(Number.isSafeInteger(page)&&page>=1&&page<=this.readerTotalPages){this.readerPageNum=page;this.render();}
    });
    this.stageEl.querySelector('.bt-reader-study')?.addEventListener('change',e=>{
      const target=e.target as HTMLInputElement;
      if(target.id==='btOcrLanguage')this.readerOcrLanguage=pdfOcrLanguage(target.value);
      if(target.id==='btOcrBatchStart')this.readerOcrBatchStart=Number(target.value)||0;
      if(target.id==='btOcrBatchEnd')this.readerOcrBatchEnd=Number(target.value)||0;
      if(target.id==='btOcrSkipNative')this.readerOcrSkipNative=target.checked;
    });
    const query=this.stageEl.querySelector<HTMLInputElement>('#btStudyQuery');
    query?.addEventListener('input',()=>{this.readerPassageQuery=query.value;this.readerPassageSeq++;this.readerPassageResults=[];this.readerPassageStatus='Press Find to search for passages.';this.refreshPdfStudyResults();});
    this.stageEl.querySelector<HTMLSelectElement>('#btStudyScope')?.addEventListener('change',e=>{this.readerPassageScope=(e.currentTarget as HTMLSelectElement).value==='nearby'?'nearby':'page';this.readerPassageSeq++;this.readerPassageResults=[];this.readerPassageStatus='Press Find to search for passages.';this.refreshPdfStudyResults();});
    this.stageEl.querySelector('#btStudyPassageForm')?.addEventListener('submit',e=>{e.preventDefault();void this.findPdfStudyPassages();});
  }

  private async findPdfStudyPassages():Promise<void>{
    const doc=this.readerPdfDoc;
    if(!doc||!this.readerAllowCopy)return;
    const seq=++this.readerPassageSeq;
    const query=this.readerPassageQuery.trim();
    this.readerPassageResults=[];
    if(!passageQueryTerms(query).length){
      this.readerPassageStatus='Enter a specific term or question to find readable passages.';
      this.refreshPdfStudyResults();return;
    }
    const pages=pdfPassagePageRange(this.readerPageNum,doc.numPages,this.readerPassageScope);
    this.readerPassageStatus=`Searching ${pages.length} page(s) locally…`;this.refreshPdfStudyResults();
    const valid=()=>!this.destroyed&&this.readerPdfDoc===doc&&this.activeTool==='pdf-reader'&&seq===this.readerPassageSeq;
    const results:PdfPassage[]=[];
    let readable=0;
    for(const page of pages){
      if(!valid())return;
      let text:string;
      try{text=await this.extractPageTextCached(page);}catch{if(!valid())return;continue;}
      if(!valid())return;
      if(text.trim())readable++;
      results.push(...rankPdfPagePassages(page,text,query));
      results.sort((a,b)=>b.score-a.score||a.page-b.page);
      results.splice(5);
    }
    if(!valid())return;
    this.readerPassageResults=results;
    this.readerPassageStatus=results.length?`Found ${results.length} matching excerpt(s) in pages ${pages[0]}–${pages.at(-1)}. Select one to open its page.`:readable?`No matching terms in pages ${pages[0]}–${pages.at(-1)}. Try a different term.`:'No readable text in the selected pages. Recognize a scanned page in Study first.';
    this.refreshPdfStudyResults();
  }

  private bindPdfReaderEvents(): void {
    this.stageEl.querySelector('#btReaderOpenAnother')?.addEventListener('click',()=>this.triggerFilePickerForActiveTool());
    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-reader-panel]').forEach(button=>{
      button.addEventListener('click',()=>{
        const panel=button.dataset.readerPanel as 'search'|'more'|'ai'|'study';
        this.readerPanel=this.readerPanel===panel?null:panel;
        if(this.readerPanel!=='study'){this.cancelReaderOcr();this.readerPassageSeq++;if(this.readerPassageStatus.startsWith('Searching'))this.readerPassageStatus='Search stopped. Press Find to try again.';this.flushPdfStudy();}
        this.stageEl.querySelectorAll<HTMLButtonElement>('[data-reader-panel]').forEach(btn=>btn.setAttribute('aria-expanded',String(btn.dataset.readerPanel===this.readerPanel)));
        this.stageEl.querySelectorAll<HTMLElement>('[data-reader-options]').forEach(section=>section.hidden=section.dataset.readerOptions!==this.readerPanel);
        if(this.readerPanel==='search') this.stageEl.querySelector<HTMLInputElement>('#btReaderSearchInp')?.focus();
        this.refreshReaderLayout();
      });
    });
    this.bindPdfStudyEvents();
    this.stageEl.querySelector<HTMLDetailsElement>('#btOcrBatchDetails')?.addEventListener('toggle',e=>{const details=e.currentTarget as HTMLDetailsElement;if(details.isConnected)this.readerOcrBatchOpen=details.open;});
    this.stageEl.querySelector('#btReaderThumbToggle')?.addEventListener('click', () => {
      this.readerShowThumbs = !this.readerShowThumbs;
      this.render();
    });
    this.stageEl.querySelector('#btReaderPrevBtn')?.addEventListener('click', () => {
      if (this.readerPageNum > 1) {
        this.readerPageNum--;
        this.render();
      }
    });
    this.stageEl.querySelector('#btReaderNextBtn')?.addEventListener('click', () => {
      if (this.readerPageNum < this.readerTotalPages) {
        this.readerPageNum++;
        this.render();
      }
    });
    this.stageEl.querySelector('#btReaderJumpForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = Number(this.stageEl.querySelector<HTMLInputElement>('#btReaderPageInp')?.value || 1);
      this.readerPageNum = Math.max(1, Math.min(this.readerTotalPages, Math.round(val)));
      this.render();
    });

    const zoomSel = this.stageEl.querySelector<HTMLSelectElement>('#btReaderZoomSel');
    zoomSel?.addEventListener('change', () => {
      this.readerZoom = zoomSel.value === 'fit' ? 'fit' : Number(zoomSel.value);
      this.render();
    });
    this.stageEl.querySelector('#btReaderRotBtn')?.addEventListener('click', () => {
      this.cancelReaderOcr();
      this.readerRotation = (this.readerRotation + 90) % 360;
      this.render();
    });
    const themeSel = this.stageEl.querySelector<HTMLSelectElement>('#btReaderThemeSel');
    themeSel?.addEventListener('change', () => {
      this.readerTheme = themeSel.value as PdfTheme;
      this.render();
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-thumb-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = Number(btn.dataset.thumbPage);
        if (p >= 1 && p <= this.readerTotalPages) {
          this.readerPageNum = p;
          this.render();
        }
      });
    });

    this.stageEl.querySelector('#btReaderSearchForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = this.stageEl.querySelector<HTMLInputElement>('#btReaderSearchInp')?.value ?? '';
      void this.searchPdfText(q);
    });
    this.stageEl.querySelector('#btReaderNextMatchBtn')?.addEventListener('click', () => {
      if (this.readerSearchMatches.length === 0) return;
      this.readerSearchMatchIdx = (this.readerSearchMatchIdx + 1) % this.readerSearchMatches.length;
      this.readerPageNum = this.readerSearchMatches[this.readerSearchMatchIdx].page;
      this.render();
    });

    this.stageEl.querySelector('#btReaderCopyTxtBtn')?.addEventListener('click', () => {
      void this.copyCurrentPdfPageText();
    });
    this.stageEl.querySelector('#btReaderExportTxtBtn')?.addEventListener('click', () => {
      void this.exportFullPdfText();
    });
    this.stageEl.querySelector('#btReaderToToolkitBtn')?.addEventListener('click', () => {
      if (this.readerPdfBytes) {
        this.pdfToolMode = 'split';
        void this.loadPdfIntoToolkitSingle(this.readerPdfName, this.readerPdfBytes, true);
      }
    });
    this.stageEl.querySelector<HTMLSelectElement>('#btReaderAiScope')?.addEventListener('change', (event) => {
      this.readerAiScope = (event.currentTarget as HTMLSelectElement).value === 'document' ? 'document' : 'page';
    });
    this.bindAiHandoffEvents(
      () => this.readerAllowCopy ? this.extractPdfForAssistant() : '',
      this.readerPdfName,
      'pdf',
      false,
    );
  }

  private bindAiHandoffEvents(
    getText: () => Promise<string> | string,
    documentName: string,
    format: string,
    useSelection = true,
  ): void {
    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-ai-assistant]').forEach((button) => {
      button.addEventListener('click', async () => {
        const assistant = button.dataset.aiAssistant ?? 'AI assistant';
        button.disabled = true;
        try {
          const text = (useSelection ? window.getSelection()?.toString().trim() : '') || await getText();
          if (!text.trim()) {
            this.setStatus('No readable text found. In PDF Study, recognize scanned pages locally first.', 'error');
            return;
          }
          const handedOff = await requestAssistantHandoff({ assistant, documentName, format, text });
          let copied = false;
          if (!handedOff) {
            try { await navigator.clipboard.writeText(text); copied = true; } catch {}
          }
          if (!handedOff && !copied) {
            this.setStatus('Material could not be shared. Select and copy the text, then open your assistant.', 'error');
            return;
          }
          const url = ASSISTANT_URLS[assistant];
          if (this.callbacks.onOpenAssistant) this.callbacks.onOpenAssistant(url);
          else window.open(url, '_blank', 'noopener,noreferrer');
          this.setStatus(handedOff
            ? `${assistant}: use Insert into prompt, then review before sending. Shared text only; the original file stays local.`
            : `${assistant}: material copied. Paste it into the prompt and review before sending.`, 'ok');
        } catch {
          this.setStatus('Could not read this material. Try selecting and copying the text.', 'error');
        } finally { button.disabled = false; }
      });
    });

    this.stageEl.querySelector('#btReaderShareSelectionBtn, #btDocShareSelectionBtn')?.addEventListener('click', async () => {
      const selected = useSelection ? window.getSelection()?.toString().trim() : '';
      const text = selected || (await getText());
      try {
        if (!text.trim()) throw new Error('No text');
        await navigator.clipboard.writeText(text);
        this.setStatus('Study text copied. Choose an assistant to share it, or paste it yourself.', 'ok');
      } catch { this.setStatus('Could not copy material. Select the text and use your system copy command.', 'error'); }
    });
  }

  /** Refit the open page after the surrounding browser changes size. */
  refreshReaderLayout(): void {
    if (this.activeTool === 'pdf-reader' && this.readerPdfDoc && this.readerZoom === 'fit') {
      requestAnimationFrame(() => { if (!this.destroyed) void this.renderCurrentPdfPage(); });
    }
  }

  private cancelReaderPaint(): void {
    this.readerRenderSeq++;
    this.readerThumbSeq++;
    this.readerRenderTask?.cancel();
    this.readerThumbTask?.cancel();
  }

  private async renderCurrentPdfPage(): Promise<void> {
    if (!this.readerPdfDoc) return;
    const seq = ++this.readerRenderSeq;
    const previous = this.readerRenderTask;
    if (previous) {
      previous.cancel();
      await previous.promise.catch(() => {});
      if (seq !== this.readerRenderSeq || this.destroyed) return;
    }
    const canvas = this.stageEl.querySelector<HTMLCanvasElement>('#btReaderCanvas');
    const viewportEl = this.stageEl.querySelector<HTMLElement>('#btReaderViewport');
    if (!canvas || !viewportEl || viewportEl.clientWidth<2) return;

    try {
      const page = await this.readerPdfDoc.getPage(this.readerPageNum);
      if (seq !== this.readerRenderSeq || this.destroyed) return;

      const rotation=(page.rotate+this.readerRotation)%360;
      const baseVp = page.getViewport({ scale: 1, rotation });
      let scale = typeof this.readerZoom === 'number' ? this.readerZoom : 1;
      if (this.readerZoom === 'fit') {
        const style=getComputedStyle(viewportEl);
        const availW=Math.max(1,viewportEl.clientWidth-parseFloat(style.paddingLeft||'0')-parseFloat(style.paddingRight||'0')-2);
        scale = Math.min(2.4, availW / baseVp.width);
      }

      const vp = page.getViewport({ scale, rotation });
      const dpr = readerRasterScale(vp.width,vp.height,Math.min(2,window.devicePixelRatio||1));
      canvas.width = Math.max(1, Math.floor(vp.width * dpr));
      canvas.height = Math.max(1, Math.floor(vp.height * dpr));
      canvas.style.width = `${Math.floor(vp.width)}px`;
      canvas.style.height = `${Math.floor(vp.height)}px`;

      const ctx = canvas.getContext('2d')!;
      const task = page.render({
        canvas,
        canvasContext: ctx,
        viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      this.readerRenderTask = task;
      try { await task.promise; } finally { if (this.readerRenderTask === task) this.readerRenderTask = null; }
      if(seq===this.readerRenderSeq&&!this.readerShowThumbs) page.cleanup();
    } catch (error) {
      if (seq === this.readerRenderSeq && !this.destroyed && !(error instanceof Error && error.name === 'RenderingCancelledException')) {
        this.setStatus('Could not render this PDF page. Try changing pages or reopening the file.', 'error');
      }
    }
  }

  private async renderPdfThumbnails(): Promise<void> {
    const document=this.readerPdfDoc;
    if(!document)return;
    const seq=++this.readerThumbSeq;
    const previous=this.readerThumbTask;
    if(previous){previous.cancel();await previous.promise.catch(()=>{});}
    const valid=()=>!this.destroyed&&this.activeTool==='pdf-reader'&&this.readerPdfDoc===document&&seq===this.readerThumbSeq;
    if(!valid())return;
    const canvases=this.stageEl.querySelectorAll<HTMLCanvasElement>('[data-thumb-canvas]');
    for(const canvas of canvases){
      if(!valid()||!canvas.isConnected)return;
      try {
        const page=await document.getPage(Number(canvas.dataset.thumbCanvas));
        if(!valid()||!canvas.isConnected)return;
        const base=page.getViewport({scale:1});
        const vp=page.getViewport({scale:readerRasterScale(base.width,base.height,0.22,PDF_THUMB_MAX_PIXELS,PDF_THUMB_MAX_EDGE)});
        canvas.width=Math.max(1,Math.floor(vp.width));canvas.height=Math.max(1,Math.floor(vp.height));
        const ctx=canvas.getContext('2d');if(!ctx)continue;
        const task=page.render({canvas,canvasContext:ctx,viewport:vp});
        this.readerThumbTask=task;
        try{await task.promise;}finally{if(this.readerThumbTask===task)this.readerThumbTask=null;}
        if(valid()&&Number(canvas.dataset.thumbCanvas)!==this.readerPageNum)page.cleanup();
      }catch{if(!valid())return;}
    }
  }

  private async extractPdfForAssistant(): Promise<string> {
    const document = this.readerPdfDoc;
    if (!document || !this.readerAllowCopy) return '';
    const first = this.readerAiScope === 'page' ? this.readerPageNum : 1;
    const last = this.readerAiScope === 'page' ? this.readerPageNum : document.numPages;
    return buildPdfAssistantExcerpt(first, last, async (page) => {
      if (this.destroyed || this.readerPdfDoc !== document) throw new Error('Document changed');
      const text = await this.extractPageTextCached(page);
      if (this.destroyed || this.readerPdfDoc !== document) throw new Error('Document changed');
      return this.readerOcrCache.get(page)?'[OCR approximation: review against original page]\n'+text:text;
    });
  }

  private async extractPageTextCached(pageNum: number): Promise<string> {
    if (!this.readerPdfDoc) return '';
    const ocr=this.readerAllowCopy?this.readerOcrCache.get(pageNum):undefined;
    if(ocr)return ocr.text;
    return this.extractNativePageTextCached(pageNum);
  }

  private async extractNativePageTextCached(pageNum:number):Promise<string>{
    if(!this.readerPdfDoc)return '';
    const cached = this.readerPageTexts.get(pageNum);
    if (cached !== undefined) return cached;
    const document=this.readerPdfDoc;
    const page = await document.getPage(pageNum);
    const content = await page.getTextContent();
    const parts: string[] = [];
    for (const item of content.items) {
      if ('str' in item && typeof item.str === 'string') {
        parts.push(item.str);
        if ('hasEOL' in item && item.hasEOL) parts.push('\n');
        else parts.push(' ');
      }
    }
    const text = parts.join('').replace(/[ \t]+\n/g, '\n').trim();
    if(this.readerPdfDoc!==document||this.destroyed)throw new Error('Document changed');
    this.readerPageTexts.set(pageNum, text);
    if(pageNum!==this.readerPageNum)page.cleanup();
    return text;
  }

  private async searchPdfText(query: string): Promise<void> {
    const seq=++this.readerSearchSeq;
    const doc=this.readerPdfDoc;
    this.readerSearchQuery = query;
    const needle = query.trim().toLowerCase();
    if (!needle || !this.readerPdfDoc) {
      this.readerSearchMatches = [];
      this.readerSearchMatchIdx = -1;
      this.render();
      return;
    }
    const matches: Array<{ page: number; count: number }> = [];
    for (let p = 1; p <= this.readerTotalPages; p++) {
      if(this.destroyed||this.readerPdfDoc!==doc||seq!==this.readerSearchSeq)return;
      let txt:string;
      try{txt=(await this.extractPageTextCached(p)).toLowerCase();}catch{return;}
      if(this.destroyed||this.readerPdfDoc!==doc||seq!==this.readerSearchSeq)return;
      let idx = 0;
      let count = 0;
      while ((idx = txt.indexOf(needle, idx)) !== -1) {
        count++;
        idx += needle.length;
      }
      if (count > 0) matches.push({ page: p, count });
    }
    this.readerSearchMatches = matches;
    if (matches.length > 0) {
      this.readerSearchMatchIdx = 0;
      this.readerPageNum = matches[0].page;
      const totalHits = matches.reduce((s, m) => s + m.count, 0);
      this.setStatus(`Found ${totalHits} match${totalHits === 1 ? '' : 'es'} across ${matches.length} page(s).`, 'ok');
    } else {
      this.readerSearchMatchIdx = -1;
      this.setStatus(`No matches found for "${query.trim()}".`, 'neutral');
    }
    this.render();
  }

  private async copyCurrentPdfPageText(): Promise<void> {
    if (!this.readerAllowCopy) {
      this.setStatus('Copying text is restricted by this PDF’s permission settings.', 'error');
      return;
    }
    try {
      const txt = await this.extractPageTextCached(this.readerPageNum);
      if (!txt) {
        this.setStatus(`Page ${this.readerPageNum} contains no selectable text layer.`, 'neutral');
        return;
      }
      await navigator.clipboard?.writeText(txt);
      this.setStatus(`Copied text from page ${this.readerPageNum} (${txt.length} chars).`, 'ok');
    } catch {
      this.setStatus('Could not copy page text.', 'error');
    }
  }

  private async exportFullPdfText(): Promise<void> {
    if (!this.readerPdfDoc) return;
    if (!this.readerAllowCopy) {
      this.setStatus('Text extraction is restricted by this PDF’s permission settings.', 'error');
      return;
    }
    try {
      const document=this.readerPdfDoc;
      const chunks: string[] = [];
      for (let p = 1; p <= document.numPages; p++) {
        if(this.readerPdfDoc!==document||this.destroyed)throw new Error('Document changed');
        const txt = await this.extractPageTextCached(p);
        chunks.push(`--- Page ${p} ---\n${txt}`);
      }
      const joined = chunks.join('\n\n');
      const bytes = new TextEncoder().encode(joined);
      const outName = `${stripFileExtension(this.readerPdfName)}.txt`;
      this.triggerDownload(outName, bytes, 'text/plain;charset=utf-8');
      this.setStatus(`Exported ${outName} (${formatFileSize(bytes.byteLength)}).`, 'ok');
    } catch (err) {
      this.setStatus(`Text export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }

  // ==================== 6. DOCUMENT READER & CONVERTER ====================

  private async loadDocumentBytes(name: string, bytes: Uint8Array): Promise<void> {
    const ext = getFileExtension(name);
    try {
      if (ext === 'docx') {
        const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const mammoth = (await import('mammoth')).default;
        const htmlRes = await mammoth.convertToHtml({ arrayBuffer: ab });
        const rawRes = await mammoth.extractRawText({ arrayBuffer: ab });
        this.docState = {
          name,
          ext,
          bytes,
          kind: 'prose',
          safeHtml: sanitizeHtmlFragment(htmlRes.value || '<p>(Empty DOCX document)</p>'),
          plainText: rawRes.value || '',
          rawSource: rawRes.value || '',
          sheets: [],
          activeSheetIdx: 0,
          sheetSearch: '',
          showSource: false,
        };
      } else if (ext === 'odt') {
        const odt = await extractOdtBytes(bytes);
        const parasHtml = odt.paragraphs
          .map((p) => `<p>${this.escapeHtml(p)}</p>`)
          .join('');
        const tablesHtml = odt.tables
          .map(
            (tbl) =>
              `<table class="bt-doc-table">${tbl
                .map(
                  (row, rIdx) =>
                    `<tr>${row
                      .map((cell) =>
                        rIdx === 0
                          ? `<th>${this.escapeHtml(cell)}</th>`
                          : `<td>${this.escapeHtml(cell)}</td>`,
                      )
                      .join('')}</tr>`,
                )
                .join('')}</table>`,
          )
          .join('');
        this.docState = {
          name,
          ext,
          bytes,
          kind: 'prose',
          safeHtml: `${parasHtml}${tablesHtml}` || '<p>(Empty ODT document)</p>',
          plainText: odt.text,
          rawSource: odt.text,
          sheets: [],
          activeSheetIdx: 0,
          sheetSearch: '',
          showSource: false,
        };
      } else if (['xlsx', 'xls', 'ods', 'csv', 'tsv'].includes(ext)) {
        const sheets = await parseSpreadsheetBytes(bytes);
        const combinedText = sheets
          .map((s) => `Sheet: ${s.name}\n${s.csv}`)
          .join('\n\n');
        this.docState = {
          name,
          ext,
          bytes,
          kind: 'spreadsheet',
          safeHtml: '',
          plainText: combinedText,
          rawSource: combinedText,
          sheets,
          activeSheetIdx: 0,
          sheetSearch: '',
          showSource: false,
        };
      } else {
        const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        if (ext === 'md' || ext === 'markdown') {
          this.docState = {
            name,
            ext,
            bytes,
            kind: 'prose',
            safeHtml: renderMarkdownToSafeHtml(text),
            plainText: text,
            rawSource: text,
            sheets: [],
            activeSheetIdx: 0,
            sheetSearch: '',
            showSource: false,
          };
        } else if (ext === 'html' || ext === 'htm') {
          const clean = sanitizeHtmlFragment(text);
          const stripped = clean.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          this.docState = {
            name,
            ext,
            bytes,
            kind: 'prose',
            safeHtml: clean,
            plainText: stripped || text,
            rawSource: text,
            sheets: [],
            activeSheetIdx: 0,
            sheetSearch: '',
            showSource: false,
          };
        } else if (ext === 'rtf') {
          const plain = stripRtfToText(text);
          const html = plain
            .split(/\n{2,}/)
            .map((p) => `<p>${this.escapeHtml(p).replace(/\n/g, '<br/>')}</p>`)
            .join('');
          this.docState = {
            name,
            ext,
            bytes,
            kind: 'prose',
            safeHtml: html || '<p>(Empty RTF document)</p>',
            plainText: plain,
            rawSource: text,
            sheets: [],
            activeSheetIdx: 0,
            sheetSearch: '',
            showSource: false,
          };
        } else {
          let formatted = text;
          if (ext === 'json') {
            try {
              formatted = JSON.stringify(JSON.parse(text), null, 2);
            } catch {
              // keep raw text
            }
          }
          this.docState = {
            name,
            ext,
            bytes,
            kind: 'code',
            safeHtml: '',
            plainText: formatted,
            rawSource: formatted,
            sheets: [],
            activeSheetIdx: 0,
            sheetSearch: '',
            showSource: true,
          };
        }
      }

      this.activeTool = 'doc-reader';
      this.docPanel=null;
      this.callbacks.onToolRouteChange?.('doc-reader');
      this.setStatus(`Opened ${name} in Document Reader (${formatFileSize(bytes.byteLength)}).`, 'ok');
      this.render();
    } catch (err) {
      this.setStatus(
        `Could not read document "${name}": ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
      this.render();
    }
  }

  private renderDocReaderStage(): void {
    if (!this.docState) {
      this.stageEl.innerHTML = `
        <div class="bt-empty-panel">
          <h3>Open a document</h3>
          <p>Read Word, spreadsheets and text files locally. Export formats or share selected text with your assistant when needed.</p>
          <button type="button" class="bt-primary-btn" id="btDocPickBtn">Open Document</button>
        </div>
      `;
      this.stageEl.querySelector('#btDocPickBtn')?.addEventListener('click', () => {
        this.triggerFilePickerForActiveTool();
      });
      return;
    }

    const doc = this.docState;
    let bodyHtml = '';

    if (doc.kind === 'spreadsheet') {
      const sheet = doc.sheets[doc.activeSheetIdx] ?? doc.sheets[0];
      const q = doc.sheetSearch.trim().toLowerCase();
      const rows = sheet ? sheet.rows : [];
      const headerRow = rows[0] ?? [];
      const dataRows = rows.slice(1).filter((r) =>
        q ? r.some((cell) => cell.toLowerCase().includes(q)) : true,
      );
      const maxCols = Math.max(headerRow.length, ...dataRows.slice(0, 80).map((r) => r.length), 1);
      const cappedRows = dataRows.slice(0, 300);

      bodyHtml = `
        <div class="bt-sheet-bar">
          <div class="bt-subtabs">
            ${doc.sheets
              .map(
                (s, i) =>
                  `<button type="button" class="bt-subtab ${i === doc.activeSheetIdx ? 'is-active' : ''}" data-sheet-idx="${i}">${this.escapeHtml(s.name)} (${s.rows.length})</button>`,
              )
              .join('')}
          </div>
          <input
            type="search"
            id="btDocSheetSearch"
            class="bt-input bt-input-sm"
            placeholder="Filter rows..."
            value="${this.escapeHtml(doc.sheetSearch)}"
          />
        </div>
        <div class="bt-table-wrap bt-doc-sheet-wrap">
          <table class="bt-table bt-sheet-table">
            <thead>
              <tr>
                <th class="bt-tabular">#</th>
                ${Array.from({ length: maxCols }, (_, c) => `<th>${this.escapeHtml(headerRow[c] ?? `Col ${c + 1}`)}</th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${cappedRows
                .map(
                  (row, rIdx) => `
                  <tr>
                    <td class="bt-tabular bt-row-num">${rIdx + 2}</td>
                    ${Array.from({ length: maxCols }, (_, c) => `<td>${this.escapeHtml(row[c] ?? '')}</td>`).join('')}
                  </tr>
                `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
        ${dataRows.length > 300 ? `<div class="bt-table-foot bt-tabular">Showing first 300 of ${dataRows.length} matching rows. Export CSV or XLSX for full data.</div>` : ''}
      `;
    } else if (doc.showSource || doc.kind === 'code') {
      bodyHtml = `<pre class="bt-doc-pre">${this.escapeHtml(doc.rawSource)}</pre>`;
    } else {
      bodyHtml = `<article class="bt-doc-prose">${doc.safeHtml}</article>`;
    }

    this.stageEl.innerHTML = `
      <div class="bt-doc-shell bt-calm-doc">
        <div class="bt-toolbar-card bt-doc-primary"><strong class="bt-doc-file" title="${this.escapeHtml(doc.name)}">${this.escapeHtml(doc.name)}</strong>
          <div class="bt-toolbar-left">
            ${
              doc.kind === 'prose'
                ? `<button type="button" class="bt-mini-btn ${!doc.showSource ? 'is-active' : ''}" id="btDocFormattedBtn">Formatted</button>
                   <button type="button" class="bt-mini-btn ${doc.showSource ? 'is-active' : ''}" id="btDocSourceBtn">Source Text</button>`
                : ''
            }
          </div>
          <div class="bt-toolbar-right"><button type="button" class="bt-ghost-btn" id="btDocOpenAnother">Open file</button><button type="button" class="bt-primary-btn" data-doc-panel="ai" aria-expanded="${this.docPanel==='ai'}">Ask AI</button><button type="button" class="bt-ghost-btn" data-doc-panel="export" aria-expanded="${this.docPanel==='export'}">Export</button></div></div><div class="bt-reader-options" data-doc-options="ai" ${this.docPanel==='ai'?'':'hidden'}><p>Share text with the assistant you choose. Review before sending.</p><div class="bt-row-btns">
            <button type="button" class="bt-ghost-btn" data-ai-assistant="ChatGPT">ChatGPT</button>
            <button type="button" class="bt-ghost-btn" data-ai-assistant="Gemini">Gemini</button>
            <button type="button" class="bt-ghost-btn" data-ai-assistant="Copilot">Copilot</button>
            <button type="button" class="bt-ghost-btn" id="btDocShareSelectionBtn">Copy text</button></div></div><div class="bt-reader-options" data-doc-options="export" ${this.docPanel==='export'?'':'hidden'}><div class="bt-row-btns">
            <button type="button" class="bt-primary-btn" id="btDocExportPdfBtn">Export PDF</button>
            <button type="button" class="bt-ghost-btn" id="btDocExportHtmlBtn">Export HTML</button>
            <button type="button" class="bt-ghost-btn" id="btDocExportTxtBtn">Export TXT</button>
            ${
              doc.kind === 'spreadsheet'
                ? '<button type="button" class="bt-ghost-btn" id="btDocExportCsvBtn">Export CSV</button><button type="button" class="bt-ghost-btn" id="btDocExportXlsxBtn">Export XLSX</button>'
                : ''
            }
          </div>
        </div>
        <div class="bt-doc-content">${bodyHtml}</div>
      </div>
    `;

    this.bindDocReaderEvents(doc);
    this.bindAiHandoffEvents(() => doc.plainText, doc.name, doc.ext);
  }

  private bindDocReaderEvents(doc: LoadedDocumentState): void {
    this.stageEl.querySelector('#btDocOpenAnother')?.addEventListener('click',()=>this.triggerFilePickerForActiveTool());
    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-doc-panel]').forEach(button=>button.addEventListener('click',()=>{
      const panel=button.dataset.docPanel as 'ai'|'export';
      this.docPanel=this.docPanel===panel?null:panel;
      this.stageEl.querySelectorAll<HTMLButtonElement>('[data-doc-panel]').forEach(btn=>btn.setAttribute('aria-expanded',String(btn.dataset.docPanel===this.docPanel)));
      this.stageEl.querySelectorAll<HTMLElement>('[data-doc-options]').forEach(section=>section.hidden=section.dataset.docOptions!==this.docPanel);
    }));

    this.stageEl.querySelector('#btDocFormattedBtn')?.addEventListener('click', () => {
      doc.showSource = false;
      this.render();
    });
    this.stageEl.querySelector('#btDocSourceBtn')?.addEventListener('click', () => {
      doc.showSource = true;
      this.render();
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-sheet-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        doc.activeSheetIdx = Number(btn.dataset.sheetIdx || 0);
        this.render();
      });
    });

    const sheetSearch = this.stageEl.querySelector<HTMLInputElement>('#btDocSheetSearch');
    sheetSearch?.addEventListener('input', () => {
      doc.sheetSearch = sheetSearch.value;
      this.render();
      const refocused = this.stageEl.querySelector<HTMLInputElement>('#btDocSheetSearch');
      if (refocused) {
        refocused.focus();
        refocused.setSelectionRange(refocused.value.length, refocused.value.length);
      }
    });

    this.stageEl.querySelector('#btDocExportPdfBtn')?.addEventListener('click', () => {
      void (async () => {
        try {
          this.startProgress('doc-reader', 'Converting document to PDF', `Typesetting ${doc.name}...`, 1);
          await this.yieldFrame();
          const pdfBytes = await exportTextToPdfBytes(doc.name, doc.plainText, {
            monospace: doc.kind !== 'prose',
          });
          const outName = `${stripFileExtension(doc.name)}.pdf`;
          this.triggerDownload(outName, pdfBytes, 'application/pdf');
          const summary = `${outName} (${formatFileSize(pdfBytes.byteLength)})`;
          this.appendConversionLog({
            suite: 'doc-reader',
            operation: 'Doc to PDF',
            sourceName: doc.name,
            targetFormat: 'PDF',
            inputBytes: doc.bytes.byteLength,
            outputBytes: pdfBytes.byteLength,
            itemCount: 1,
            status: 'success',
            detail: `Exported ${outName}`,
          });
          this.finishProgressSuccess('doc-reader', 'PDF exported', summary);
          this.setStatus(`Converted ${doc.name} -> ${summary}.`, 'ok');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.appendConversionLog({
            suite: 'doc-reader',
            operation: 'Doc to PDF',
            sourceName: doc.name,
            targetFormat: 'PDF',
            inputBytes: doc.bytes.byteLength,
            outputBytes: 0,
            itemCount: 1,
            status: 'error',
            detail: msg,
          });
          this.finishProgressError('doc-reader', 'PDF export failed', msg);
          this.setStatus(`PDF export failed: ${msg}`, 'error');
        }
      })();
    });

    this.stageEl.querySelector('#btDocExportHtmlBtn')?.addEventListener('click', () => {
      const inner =
        doc.kind === 'prose'
          ? doc.safeHtml
          : doc.kind === 'spreadsheet'
            ? `<pre>${this.escapeHtml(doc.plainText)}</pre>`
            : `<pre>${this.escapeHtml(doc.rawSource)}</pre>`;
      const fullHtml = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><title>${this.escapeHtml(doc.name)}</title><style>body{font-family:system-ui,sans-serif;max-width:840px;margin:32px auto;padding:0 20px;line-height:1.6;color:#111827}table{border-collapse:collapse;width:100%}th,td{border:1px solid #d1d5db;padding:6px 10px;text-align:left}</style></head><body>${inner}</body></html>`;
      const outName = `${stripFileExtension(doc.name)}.html`;
      const outBytes = new TextEncoder().encode(fullHtml);
      this.triggerDownload(outName, outBytes, 'text/html;charset=utf-8');
      this.appendConversionLog({
        suite: 'doc-reader',
        operation: 'Doc to HTML',
        sourceName: doc.name,
        targetFormat: 'HTML',
        inputBytes: doc.bytes.byteLength,
        outputBytes: outBytes.byteLength,
        itemCount: 1,
        status: 'success',
        detail: `Exported ${outName}`,
      });
      this.finishProgressSuccess('doc-reader', 'HTML exported', outName);
      this.setStatus(`Exported ${outName}.`, 'ok');
    });

    this.stageEl.querySelector('#btDocExportTxtBtn')?.addEventListener('click', () => {
      const outName = `${stripFileExtension(doc.name)}.txt`;
      const outBytes = new TextEncoder().encode(doc.plainText);
      this.triggerDownload(outName, outBytes, 'text/plain;charset=utf-8');
      this.appendConversionLog({
        suite: 'doc-reader',
        operation: 'Doc to TXT',
        sourceName: doc.name,
        targetFormat: 'TXT',
        inputBytes: doc.bytes.byteLength,
        outputBytes: outBytes.byteLength,
        itemCount: 1,
        status: 'success',
        detail: `Exported ${outName}`,
      });
      this.finishProgressSuccess('doc-reader', 'Text exported', outName);
      this.setStatus(`Exported ${outName}.`, 'ok');
    });

    this.stageEl.querySelector('#btDocExportCsvBtn')?.addEventListener('click', () => {
      const activeSheet = doc.sheets[doc.activeSheetIdx] ?? doc.sheets[0];
      if (!activeSheet) return;
      const csv = spreadsheetRowsToCsv(activeSheet.rows);
      const outName = `${stripFileExtension(doc.name)}-${activeSheet.name}.csv`;
      const outBytes = new TextEncoder().encode(csv);
      this.triggerDownload(outName, outBytes, 'text/csv;charset=utf-8');
      this.appendConversionLog({
        suite: 'doc-reader',
        operation: 'Sheet to CSV',
        sourceName: doc.name,
        targetFormat: 'CSV',
        inputBytes: doc.bytes.byteLength,
        outputBytes: outBytes.byteLength,
        itemCount: 1,
        status: 'success',
        detail: `Sheet "${activeSheet.name}" (${activeSheet.rows.length} rows)`,
      });
      this.finishProgressSuccess('doc-reader', 'CSV exported', outName);
      this.setStatus(`Exported ${outName}.`, 'ok');
    });

    this.stageEl.querySelector('#btDocExportXlsxBtn')?.addEventListener('click', async () => {
      const XLSX = await import('xlsx');
      const wb = XLSX.utils.book_new();
      for (const s of doc.sheets) {
        const ws = XLSX.utils.aoa_to_sheet(s.rows);
        XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31) || 'Sheet1');
      }
      const outArr = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
      const outBytes = new Uint8Array(outArr);
      const outName = `${stripFileExtension(doc.name)}.xlsx`;
      this.triggerDownload(
        outName,
        outBytes,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      this.appendConversionLog({
        suite: 'doc-reader',
        operation: 'Sheet to XLSX',
        sourceName: doc.name,
        targetFormat: 'XLSX',
        inputBytes: doc.bytes.byteLength,
        outputBytes: outBytes.byteLength,
        itemCount: Math.max(1, doc.sheets.length),
        status: 'success',
        detail: `Workbook (${doc.sheets.length} sheet(s))`,
      });
      this.finishProgressSuccess('doc-reader', 'XLSX exported', `${outName} (${formatFileSize(outBytes.byteLength)})`);
      this.setStatus(`Exported ${outName} (${formatFileSize(outBytes.byteLength)}).`, 'ok');
    });
  }

  // ==================== 7. MULTI-FILE BATCH FORMAT CONVERTER ====================

  private async addFilesToConverterQueue(files: File[]): Promise<File[] | void> {
    let added = 0;
    for (const f of files) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const tool = detectToolForFilename(f.name);
        this.converterQueue.push({
          id: `conv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: f.name,
          bytes,
          mime: f.type || 'application/octet-stream',
          tool,
          status: 'queued',
        });
        added++;
      } catch {
        // skip
      }
    }
    this.activeTool = 'converter';
    this.callbacks.onToolRouteChange?.('converter');
    if (added > 0) {
      this.setStatus(`Added ${added} file${added === 1 ? '' : 's'} to Batch Converter queue.`, 'ok');
    }
    this.render();
  }

  private renderBatchConverterStage(): void {
    const counts: Record<ConverterCategory, number> = {
      all: this.converterQueue.length,
      zip: 0,
      tar: 0,
      '7z': 0,
      rar: 0,
      other: 0,
    };
    for (const item of this.converterQueue) {
      const cat = classifyConverterCategory(item.name, item.bytes);
      counts[cat]++;
    }

    const presetCounts: Record<ConverterFormatPresetId, number> = {
      all: this.converterQueue.length,
      archives: 0,
      images: 0,
      pdf: 0,
      documents: 0,
      spreadsheets: 0,
    };
    for (const item of this.converterQueue) {
      for (const preset of CONVERTER_FORMAT_PRESETS) {
        if (preset.id !== 'all' && matchesConverterFormatPreset(item, preset.id)) {
          presetCounts[preset.id]++;
        }
      }
    }

    const filteredItems = filterConverterItems(
      this.converterQueue,
      this.converterCategory,
      this.converterSearchQuery,
      this.converterFormatPreset,
    );
    const hasActiveFilter =
      this.converterCategory !== 'all' ||
      this.converterFormatPreset !== 'all' ||
      this.converterSearchQuery.trim().length > 0;
    const activePresetDef = CONVERTER_FORMAT_PRESETS.find((p) => p.id === this.converterFormatPreset);
    const filteredTotalBytes = filteredItems.reduce((acc, item) => acc + item.bytes.byteLength, 0);

    const categoryTabs: Array<{ id: ConverterCategory; label: string }> = [
      { id: 'all', label: 'All' },
      { id: 'zip', label: 'ZIP' },
      { id: 'tar', label: 'TAR' },
      { id: '7z', label: '7Z' },
      { id: 'rar', label: 'RAR' },
      { id: 'other', label: 'Media & Docs' },
    ];

    const runBtnLabel = this.converterBusy
      ? 'Converting...'
      : hasActiveFilter
        ? `Convert Filtered (${filteredItems.length}) -> .${this.converterTargetArchive.toUpperCase()}`
        : `Batch Convert & Download .${this.converterTargetArchive.toUpperCase()}`;

    this.stageEl.innerHTML = `
      <div class="bt-zip-layout">
        <div class="bt-toolbar-card">
          <div class="bt-toolbar-left">
            <label class="bt-inline-field">
              <span>Image Output</span>
              <select id="btConvImgSel" class="bt-input bt-input-sm" ${this.converterBusy ? 'disabled' : ''}>
                <option value="webp" ${this.converterTargetImage === 'webp' ? 'selected' : ''}>WebP (.webp)</option>
                <option value="png" ${this.converterTargetImage === 'png' ? 'selected' : ''}>PNG (.png)</option>
                <option value="jpeg" ${this.converterTargetImage === 'jpeg' ? 'selected' : ''}>JPEG (.jpg)</option>
              </select>
            </label>
            <label class="bt-inline-field">
              <span>Document Output</span>
              <select id="btConvDocSel" class="bt-input bt-input-sm" ${this.converterBusy ? 'disabled' : ''}>
                <option value="pdf" ${this.converterTargetDoc === 'pdf' ? 'selected' : ''}>PDF (.pdf)</option>
                <option value="html" ${this.converterTargetDoc === 'html' ? 'selected' : ''}>HTML (.html)</option>
                <option value="txt" ${this.converterTargetDoc === 'txt' ? 'selected' : ''}>Plain Text (.txt)</option>
                <option value="md" ${this.converterTargetDoc === 'md' ? 'selected' : ''}>Markdown (.md)</option>
              </select>
            </label>
            <label class="bt-inline-field">
              <span>Archive Bundle</span>
              <select id="btConvArchSel" class="bt-input bt-input-sm" ${this.converterBusy ? 'disabled' : ''}>
                <option value="zip" ${this.converterTargetArchive === 'zip' ? 'selected' : ''}>ZIP (.zip)</option>
                <option value="tar" ${this.converterTargetArchive === 'tar' ? 'selected' : ''}>TAR (.tar)</option>
              </select>
            </label>
          </div>
          <div class="bt-toolbar-right">
            <button type="button" class="bt-ghost-btn" id="btConvAddFilesBtn" ${this.converterBusy ? 'disabled' : ''}>+ Add Files</button>
            <button type="button" class="bt-ghost-btn" id="btConvClearBtn" ${this.converterQueue.length === 0 || this.converterBusy ? 'disabled' : ''}>Clear Queue</button>
            <button type="button" class="bt-primary-btn" id="btConvRunBtn" ${filteredItems.length === 0 || this.converterBusy ? 'disabled' : ''}>${runBtnLabel}</button>
          </div>
        </div>

        <div class="bt-conv-filterbar">
          <div class="bt-conv-filter-top">
            <div class="bt-subtabs" role="tablist" aria-label="Format categories">
              ${categoryTabs
                .map(
                  (tab) => `
                    <button
                      type="button"
                      role="tab"
                      aria-selected="${this.converterCategory === tab.id}"
                      class="bt-subtab ${this.converterCategory === tab.id ? 'is-active' : ''}"
                      data-conv-cat="${tab.id}"
                    >
                      <span>${tab.label}</span>
                      <span class="bt-tab-count bt-tabular">${counts[tab.id]}</span>
                    </button>
                  `,
                )
                .join('')}
            </div>
            <div class="bt-conv-search-wrap">
              <input
                type="search"
                id="btConvSearchInp"
                class="bt-input bt-input-sm bt-conv-search"
                placeholder="Quick filter by name, extension, or status..."
                value="${this.escapeHtml(this.converterSearchQuery)}"
                aria-label="Quick filter queued files"
              />
              ${
                hasActiveFilter
                  ? '<button type="button" class="bt-mini-btn" id="btConvResetFilterBtn">Reset</button>'
                  : ''
              }
            </div>
          </div>
          <div class="bt-conv-presetbar" role="group" aria-label="Pre-configured format filters">
            <span class="bt-conv-preset-label">Quick Format</span>
            <div class="bt-conv-presets">
              ${CONVERTER_FORMAT_PRESETS.map(
                (preset) => `
                  <button
                    type="button"
                    aria-pressed="${this.converterFormatPreset === preset.id}"
                    title="${this.escapeHtml(preset.title)}"
                    class="bt-preset-btn ${this.converterFormatPreset === preset.id ? 'is-active' : ''}"
                    data-conv-preset="${preset.id}"
                  >
                    <span>${preset.label}</span>
                    <span class="bt-tab-count bt-tabular">${presetCounts[preset.id]}</span>
                  </button>
                `,
              ).join('')}
            </div>
          </div>
        </div>

        <div class="bt-table-meta">
          <span class="bt-tabular">
            ${
              hasActiveFilter
                ? `Showing ${filteredItems.length} of ${this.converterQueue.length} queued items`
                : `${this.converterQueue.length} items queued for bulk conversion`
            }
          </span>
          <span class="bt-tabular">
            ${filteredItems.length > 0 ? `Visible size: ${formatFileSize(filteredTotalBytes)}` : ''}
          </span>
        </div>

        ${
          this.converterQueue.length === 0
            ? `
            <div class="bt-empty-panel">
              <h3>Multi-File Batch Format Converter</h3>
              <p>Drop ZIP, TAR, 7Z, RAR archives, images, PDFs, word documents, spreadsheets, or text files here to bulk filter, convert, and bundle them into a .zip or .tar archive.</p>
              <button type="button" class="bt-primary-btn" id="btConvPickBtn">Select Files to Convert</button>
            </div>
          `
            : filteredItems.length === 0
              ? `
              <div class="bt-empty-panel">
                <h3>No Matching Files</h3>
                <p>No queued files match ${this.converterFormatPreset !== 'all' && activePresetDef ? `the ${activePresetDef.label} format preset` : this.converterCategory === 'all' ? 'your search query' : `the ${this.converterCategory.toUpperCase()} category`}${this.converterSearchQuery.trim() ? ` for "${this.escapeHtml(this.converterSearchQuery.trim())}"` : ''}.</p>
                <div class="bt-btn-row">
                  <button type="button" class="bt-ghost-btn" id="btConvEmptyResetBtn">Reset Filters</button>
                  <button type="button" class="bt-primary-btn" id="btConvEmptyAddBtn">+ Add Files</button>
                </div>
              </div>
            `
              : `
              <div class="bt-table-wrap">
                <table class="bt-table">
                  <thead>
                    <tr>
                      <th>Filename</th>
                      <th>Category</th>
                      <th>Type Detected</th>
                      <th>Original Size</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${filteredItems
                      .map((item) => {
                        const cat = classifyConverterCategory(item.name, item.bytes);
                        const catLabel = cat === 'other' ? 'FILE' : cat.toUpperCase();
                        return `
                          <tr data-conv-row-id="${this.escapeHtml(item.id)}">
                            <td class="bt-td-path"><strong>${this.escapeHtml(item.name)}</strong></td>
                            <td><span class="bt-cat-label">${catLabel}</span></td>
                            <td><span class="bt-card-meta">${item.tool.toUpperCase()}</span></td>
                            <td class="bt-tabular">${formatFileSize(item.bytes.byteLength)}</td>
                            <td data-conv-row-status="${this.escapeHtml(item.id)}">${this.renderConverterRowStatusHtml(item)}</td>
                            <td>
                              <button type="button" class="bt-icon-del" data-conv-del="${this.escapeHtml(item.id)}" aria-label="Remove item" ${this.converterBusy ? 'disabled' : ''}>×</button>
                            </td>
                          </tr>
                        `;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>
            `
        }
      </div>
    `;

    this.bindBatchConverterEvents();
  }

  private renderConverterRowStatusHtml(item: ConverterQueueItem): string {
    const status = item.status ?? 'queued';
    if (status === 'processing') {
      return '<span class="bt-row-status is-processing"><span class="bt-spinner-sm" aria-hidden="true"></span><span>Converting...</span></span>';
    }
    if (status === 'done') {
      return `<span class="bt-row-status is-done"><svg class="bt-check-sm" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 8.4L6.6 11.8L12.8 4.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="bt-tabular">${this.escapeHtml(item.outputDetail ?? 'Converted')}</span></span>`;
    }
    if (status === 'error') {
      return `<span class="bt-row-status is-error"><span>${this.escapeHtml(item.outputDetail ?? 'Failed')}</span></span>`;
    }
    return '<span class="bt-row-status is-queued"><span>Queued</span></span>';
  }

  private updateConverterRowStatusDom(itemId: string): void {
    const item = this.converterQueue.find((q) => q.id === itemId);
    const cell = this.stageEl.querySelector<HTMLElement>(`[data-conv-row-status="${CSS.escape(itemId)}"]`);
    if (item && cell) {
      cell.innerHTML = this.renderConverterRowStatusHtml(item);
    }
  }

  private bindBatchConverterEvents(): void {
    const imgSel = this.stageEl.querySelector<HTMLSelectElement>('#btConvImgSel');
    imgSel?.addEventListener('change', () => {
      this.converterTargetImage = imgSel.value as 'webp' | 'png' | 'jpeg';
    });
    const docSel = this.stageEl.querySelector<HTMLSelectElement>('#btConvDocSel');
    docSel?.addEventListener('change', () => {
      this.converterTargetDoc = docSel.value as 'pdf' | 'html' | 'txt' | 'md';
    });
    const archSel = this.stageEl.querySelector<HTMLSelectElement>('#btConvArchSel');
    archSel?.addEventListener('change', () => {
      this.converterTargetArchive = archSel.value as 'zip' | 'tar';
      this.render();
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-conv-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextCat = btn.dataset.convCat as ConverterCategory | undefined;
        if (!nextCat || nextCat === this.converterCategory) return;
        this.converterCategory = nextCat;
        if (
          ['zip', 'tar', '7z', 'rar'].includes(nextCat) &&
          this.converterFormatPreset !== 'all' &&
          this.converterFormatPreset !== 'archives'
        ) {
          this.converterFormatPreset = 'all';
        } else if (nextCat === 'other' && this.converterFormatPreset === 'archives') {
          this.converterFormatPreset = 'all';
        }
        this.render();
      });
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-conv-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const clickedPreset = btn.dataset.convPreset as ConverterFormatPresetId | undefined;
        if (!clickedPreset) return;
        const nextPreset: ConverterFormatPresetId =
          clickedPreset !== 'all' && this.converterFormatPreset === clickedPreset
            ? 'all'
            : clickedPreset;
        this.converterFormatPreset = nextPreset;
        if (nextPreset === 'archives' && this.converterCategory === 'other') {
          this.converterCategory = 'all';
        } else if (
          nextPreset !== 'all' &&
          nextPreset !== 'archives' &&
          ['zip', 'tar', '7z', 'rar'].includes(this.converterCategory)
        ) {
          this.converterCategory = 'all';
        }
        this.render();
      });
    });

    const searchInp = this.stageEl.querySelector<HTMLInputElement>('#btConvSearchInp');
    searchInp?.addEventListener('input', () => {
      this.converterSearchQuery = searchInp.value;
      this.render();
      const refocused = this.stageEl.querySelector<HTMLInputElement>('#btConvSearchInp');
      if (refocused) {
        refocused.focus();
        refocused.setSelectionRange(refocused.value.length, refocused.value.length);
      }
    });

    const resetFilters = () => {
      this.converterCategory = 'all';
      this.converterFormatPreset = 'all';
      this.converterSearchQuery = '';
      this.render();
    };
    this.stageEl.querySelector('#btConvResetFilterBtn')?.addEventListener('click', resetFilters);
    this.stageEl.querySelector('#btConvEmptyResetBtn')?.addEventListener('click', resetFilters);

    const openConvPicker = () => {
      this.pickTempFiles('', true, (files) => void this.addFilesToConverterQueue(files));
    };
    this.stageEl.querySelector('#btConvAddFilesBtn')?.addEventListener('click', openConvPicker);
    this.stageEl.querySelector('#btConvPickBtn')?.addEventListener('click', openConvPicker);
    this.stageEl.querySelector('#btConvEmptyAddBtn')?.addEventListener('click', openConvPicker);

    this.stageEl.querySelector('#btConvClearBtn')?.addEventListener('click', () => {
      this.converterQueue = [];
      this.converterCategory = 'all';
      this.converterFormatPreset = 'all';
      this.converterSearchQuery = '';
      this.render();
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-conv-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.convDel;
        if (!id) return;
        this.converterQueue = this.converterQueue.filter((q) => q.id !== id);
        this.render();
      });
    });

    this.stageEl.querySelector('#btConvRunBtn')?.addEventListener('click', () => {
      void this.runBatchConversion();
    });
  }

  private async runBatchConversion(): Promise<void> {
    try {
      const targetItems = filterConverterItems(
        this.converterQueue,
        this.converterCategory,
        this.converterSearchQuery,
        this.converterFormatPreset,
      );
      if (targetItems.length === 0) {
        this.setStatus('No matching files queued for conversion.', 'error');
        return;
      }

      for (const item of targetItems) {
        item.status = 'queued';
        item.outputDetail = undefined;
      }
      this.converterBusy = true;
      const total = targetItems.length;
      this.startProgress('converter', 'Converting files', `Preparing ${total} queued item(s)...`, total);
      this.render();
      this.setStatus(`Converting ${total} files...`, 'neutral');

      const convertedEntries: Array<{ path: string; data: Uint8Array }> = [];
      const prevImgFormat = this.imgFormat;

      for (let i = 0; i < total; i++) {
        const item = targetItems[i];
        item.status = 'processing';
        this.updateConverterRowStatusDom(item.id);
        this.updateProgress({
          completedCount: i,
          percent: computeProgressPercent(i, total, 5, 74),
          detail: `Converting ${item.name}...`,
        });
        await this.yieldFrame();

        try {
          const base = stripFileExtension(item.name);
          const category = classifyConverterCategory(item.name, item.bytes);

          if (category === 'zip') {
            const JSZip = (await import('jszip')).default;
            const zip = await JSZip.loadAsync(item.bytes);
            let extractedCount = 0;
            for (const [entryPath, fileObj] of Object.entries(zip.files)) {
              if (fileObj.dir) continue;
              const entryBytes = await fileObj.async('uint8array');
              convertedEntries.push({
                path: `converted-archives/${base}/${entryPath.replace(/^\/+/, '')}`,
                data: entryBytes,
              });
              extractedCount++;
            }
            item.outputDetail = `${extractedCount} entries -> .${this.converterTargetArchive}`;
          } else if (category === 'tar') {
            const parsedTar = parseTarBytes(item.bytes).filter((e) => !e.dir);
            if (parsedTar.length > 0) {
              for (const entry of parsedTar) {
                convertedEntries.push({
                  path: `converted-archives/${base}/${entry.path}`,
                  data: entry.data,
                });
              }
              item.outputDetail = `${parsedTar.length} tar entries -> .${this.converterTargetArchive}`;
            } else {
              convertedEntries.push({ path: `archives/tar/${item.name}`, data: item.bytes });
              item.outputDetail = `TAR bundled · ${formatFileSize(item.bytes.byteLength)}`;
            }
          } else if (category === '7z' || category === 'rar') {
            const sig = detectArchiveSignature(item.bytes);
            convertedEntries.push({ path: `archives/${category}/${item.name}`, data: item.bytes });
            item.outputDetail = `${sig ? `${sig.toUpperCase()} verified` : category.toUpperCase()} · ${formatFileSize(item.bytes.byteLength)}`;
          } else if (item.tool === 'image') {
            const imgItem = await this.createImageItemFromBytes(item.name, item.bytes, item.mime);
            this.imgFormat = `image/${this.converterTargetImage}` as ImageFormat;
            const out = await this.encodeImageItemOutput(imgItem, imgItem.naturalWidth, imgItem.naturalHeight);
            URL.revokeObjectURL(imgItem.bitmapUrl);
            convertedEntries.push({
              path: `converted-images/${base}.${out.ext}`,
              data: out.bytes,
            });
            item.outputDetail = `.${out.ext} · ${formatFileSize(out.bytes.byteLength)}`;
          } else if (item.tool === 'doc-reader' || item.tool === 'pdf-reader' || item.tool === 'pdf-tools') {
            const ext = getFileExtension(item.name);
            let textContent = '';
            try {
              if (ext === 'docx') {
                const ab = item.bytes.buffer.slice(item.bytes.byteOffset, item.bytes.byteOffset + item.bytes.byteLength) as ArrayBuffer;
                const mammoth = (await import('mammoth')).default;
                const r = await mammoth.extractRawText({ arrayBuffer: ab });
                textContent = r.value || '';
              } else if (ext === 'odt') {
                const odt = await extractOdtBytes(item.bytes);
                textContent = odt.text;
              } else if (['xlsx', 'xls', 'ods', 'csv', 'tsv'].includes(ext)) {
                const sheets = await parseSpreadsheetBytes(item.bytes);
                textContent = sheets.map((s) => `Sheet: ${s.name}\n${s.csv}`).join('\n\n');
              } else {
                textContent = new TextDecoder('utf-8', { fatal: false }).decode(item.bytes);
              }
            } catch {
              textContent = `[Could not parse content of ${item.name}]`;
            }

            let outBytes: Uint8Array;
            let outExt = this.converterTargetDoc;
            if (this.converterTargetDoc === 'pdf') {
              outBytes = await exportTextToPdfBytes(base, textContent);
            } else if (this.converterTargetDoc === 'html') {
              const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${this.escapeHtml(item.name)}</title></head><body><pre>${this.escapeHtml(textContent)}</pre></body></html>`;
              outBytes = new TextEncoder().encode(html);
            } else if (this.converterTargetDoc === 'md') {
              const md = `# ${base}\n\n${textContent}`;
              outBytes = new TextEncoder().encode(md);
            } else {
              outExt = 'txt';
              outBytes = new TextEncoder().encode(textContent);
            }
            convertedEntries.push({ path: `converted-docs/${base}.${outExt}`, data: outBytes });
            item.outputDetail = `.${outExt} · ${formatFileSize(outBytes.byteLength)}`;
          } else {
            convertedEntries.push({ path: `other/${item.name}`, data: item.bytes });
            item.outputDetail = `copied · ${formatFileSize(item.bytes.byteLength)}`;
          }
          item.status = 'done';
        } catch (itemErr) {
          item.status = 'error';
          item.outputDetail = itemErr instanceof Error ? itemErr.message : 'Error';
        }

        this.updateConverterRowStatusDom(item.id);
        this.updateProgress({
          completedCount: i + 1,
          percent: computeProgressPercent(i + 1, total, 5, 74),
        });
      }

      this.imgFormat = prevImgFormat;

      const archiveExt = this.converterTargetArchive;
      const outFilename = `multi-converted.${archiveExt}`;
      this.updateProgress({
        detail: `Packaging ${outFilename}...`,
        percent: 76,
      });
      await this.yieldFrame();

      const outBundleBytes =
        archiveExt === 'tar'
          ? buildTarBytes(convertedEntries, (pct, curFile) => {
              this.updateProgress({
                percent: computeProgressPercent(pct, 100, 76, 99),
                detail: curFile ? `Writing TAR entry ${curFile}...` : `Packaging ${outFilename}...`,
              });
            })
          : await buildZipBytes(convertedEntries, 6, (pct, curFile) => {
              this.updateProgress({
                percent: computeProgressPercent(pct, 100, 76, 99),
                detail: curFile ? `Compressing ${curFile}...` : `Packaging ${outFilename}...`,
              });
            });

      const outMime = archiveExt === 'tar' ? 'application/x-tar' : 'application/zip';
      this.triggerDownload(outFilename, outBundleBytes, outMime);
      const totalInputBytes = targetItems.reduce((sum, item) => sum + item.bytes.byteLength, 0);
      const errCount = targetItems.filter((item) => item.status === 'error').length;
      const summary = `${targetItems.length} source item(s) packaged into ${outFilename} (${formatFileSize(outBundleBytes.byteLength)})`;
      this.appendConversionLog({
        suite: 'converter',
        operation: 'Batch Convert',
        sourceName: `${targetItems.length} file(s)`,
        targetFormat: archiveExt.toUpperCase(),
        inputBytes: totalInputBytes,
        outputBytes: outBundleBytes.byteLength,
        itemCount: targetItems.length,
        status: errCount === targetItems.length ? 'error' : 'success',
        detail: `${targetItems.length - errCount}/${targetItems.length} converted to .${archiveExt} (img:${this.converterTargetImage}, doc:${this.converterTargetDoc})`,
      });
      this.finishProgressSuccess('converter', 'Batch conversion complete', summary);
      this.setStatus(`Successfully converted ${summary}.`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appendConversionLog({
        suite: 'converter',
        operation: 'Batch Convert',
        sourceName: `${this.converterQueue.length} file(s)`,
        targetFormat: this.converterTargetArchive.toUpperCase(),
        inputBytes: this.converterQueue.reduce((sum, item) => sum + item.bytes.byteLength, 0),
        outputBytes: 0,
        itemCount: Math.max(1, this.converterQueue.length),
        status: 'error',
        detail: msg,
      });
      this.finishProgressError('converter', 'Batch conversion failed', msg);
      this.setStatus(`Batch conversion failed: ${msg}`, 'error');
    } finally {
      this.converterBusy = false;
      this.render();
    }
  }

  // ==================== 8. SESSION TELEMETRY & PDF REPORT ====================

  private getTelemetrySnapshot(): CultivationTelemetryReportSnapshot {
    if (this.callbacks.getCultivationTelemetry) {
      return this.callbacks.getCultivationTelemetry();
    }
    return collectPersistedCultivationTelemetry(this.reportCallsign);
  }

  private renderSessionReportStage(): void {
    const telemetry = this.getTelemetrySnapshot();
    const filteredLogs =
      this.reportLogSuiteFilter === 'all'
        ? this.conversionLogs
        : this.conversionLogs.filter((l) => l.suite === this.reportLogSuiteFilter);
    const logSummary = summarizeConversionLogs(filteredLogs);
    const hasSections =
      this.reportIncludeCultivation || this.reportIncludeMilestones || this.reportIncludeLogs;
    const recentMilestones = [...telemetry.milestones].reverse().slice(0, 5);

    const suiteLabelMap: Record<ConversionLogSuite, string> = {
      image: 'Image Studio',
      zip: 'ZIP Studio',
      'pdf-tools': 'PDF Toolkit',
      'doc-reader': 'Doc Reader',
      converter: 'Batch Conv',
      report: 'Report',
    };

    this.stageEl.innerHTML = `
      <div class="bt-report-shell">
        <div class="bt-toolbar-card bt-report-toolbar">
          <div class="bt-toolbar-left">
            <label class="bt-inline-field">
              <span>Report Title</span>
              <input type="text" id="btRepTitleInp" class="bt-input bt-input-sm bt-report-title-inp" value="${this.escapeHtml(this.reportTitle)}" />
            </label>
            <label class="bt-inline-field">
              <span>Cultivator</span>
              <input type="text" id="btRepCallsignInp" class="bt-input bt-input-sm" value="${this.escapeHtml(this.reportCallsign)}" />
            </label>
            <label class="bt-inline-field">
              <span>Page Size</span>
              <select id="btRepPageSizeSel" class="bt-input bt-input-sm">
                <option value="a4" ${this.reportPageSize === 'a4' ? 'selected' : ''}>A4</option>
                <option value="letter" ${this.reportPageSize === 'letter' ? 'selected' : ''}>US Letter</option>
              </select>
            </label>
          </div>
          <div class="bt-toolbar-right">
            <button type="button" class="bt-ghost-btn" id="btRepRefreshBtn" ${this.reportBusy ? 'disabled' : ''}>Refresh Snapshot</button>
            <button type="button" class="bt-ghost-btn" id="btRepPreviewReaderBtn" ${this.reportBusy || !hasSections ? 'disabled' : ''}>Preview in PDF Reader</button>
            <button type="button" class="bt-primary-btn" id="btRepExportPdfBtn" ${this.reportBusy || !hasSections ? 'disabled' : ''}>${this.reportBusy ? 'Generating PDF...' : 'Export PDF Report'}</button>
          </div>
        </div>

        <div class="bt-report-checks">
          <label class="bt-check-inline">
            <input type="checkbox" id="btRepIncCultivation" ${this.reportIncludeCultivation ? 'checked' : ''} />
            <span>Cultivation Telemetry</span>
          </label>
          <label class="bt-check-inline">
            <input type="checkbox" id="btRepIncMilestones" ${this.reportIncludeMilestones ? 'checked' : ''} />
            <span>Milestones &amp; Reliquary Drops (${telemetry.milestones.length})</span>
          </label>
          <label class="bt-check-inline">
            <input type="checkbox" id="btRepIncLogs" ${this.reportIncludeLogs ? 'checked' : ''} />
            <span>Conversion Audit Logs (${filteredLogs.length})</span>
          </label>
          <span class="bt-report-source-note bt-tabular">Snapshot: ${telemetry.sourceMode === 'live' ? 'Live Active Session' : 'Saved Cultivation Profile'}</span>
        </div>

        <div class="bt-kpi-grid">
          <div class="bt-kpi-card">
            <span class="bt-kpi-label">Ascension Stage</span>
            <strong class="bt-kpi-val bt-tabular">Lv ${telemetry.level}/${telemetry.maxLevel} · ${this.escapeHtml(telemetry.stageTitle)}</strong>
            <span class="bt-kpi-sub">${this.escapeHtml(telemetry.realmName)}</span>
          </div>
          <div class="bt-kpi-card">
            <span class="bt-kpi-label">Humanity Progress</span>
            <strong class="bt-kpi-val bt-tabular">${telemetry.humanity.humanityPercent}%</strong>
            <progress class="bt-report-progress" max="100" value="${telemetry.humanity.humanityPercent}"></progress>
          </div>
          <div class="bt-kpi-card">
            <span class="bt-kpi-label">Conversion Ops</span>
            <strong class="bt-kpi-val bt-tabular">${logSummary.totalOps}</strong>
            <span class="bt-kpi-sub bt-tabular">${logSummary.totalItemsProcessed} item(s) · ${formatFileSize(logSummary.totalOutputBytes)} out</span>
          </div>
          <div class="bt-kpi-card">
            <span class="bt-kpi-label">Audit Success</span>
            <strong class="bt-kpi-val bt-tabular">${logSummary.successRatePct}%</strong>
            <span class="bt-kpi-sub bt-tabular">${logSummary.successCount} OK · ${logSummary.errorCount} ERR</span>
          </div>
        </div>

        <div class="bt-report-grid">
          <section class="bt-panel-block bt-report-pane">
            <div class="bt-block-head">
              <span>Cultivation Telemetry Preview</span>
              <span class="bt-card-meta">${this.escapeHtml(telemetry.zoneName)}</span>
            </div>
            <div class="bt-report-kv">
              <div><span>Essence XP</span><strong class="bt-tabular">${telemetry.xp.toLocaleString()} (${telemetry.xpProgressPct}%)</strong></div>
              <div><span>Trial Peaks</span><strong class="bt-tabular">${telemetry.visitedCount}/${telemetry.totalLandmarks}</strong></div>
              <div><span>Highest Altitude</span><strong class="bt-tabular">${telemetry.highestAltitudeMeters} m</strong></div>
              <div><span>Distance / Time</span><strong class="bt-tabular">${Math.round(telemetry.distanceMeters).toLocaleString()} m · ${formatReportDuration(telemetry.timePlayedSeconds)}</strong></div>
              <div><span>Combat Record</span><strong class="bt-tabular">${telemetry.beastsDefeated} Beasts · ${telemetry.ghostsDefeated} Ghosts</strong></div>
              <div><span>Cultivation Rate</span><strong class="bt-tabular">${telemetry.cultivationMult.toFixed(2)}× (+${telemetry.permanentResonancePct}% Perm)</strong></div>
              <div><span>Soul Echo &amp; Archives</span><strong class="bt-tabular">${telemetry.soulEchoVictories} Echo Wins · ${telemetry.soulArchivesUnlocked}/${telemetry.soulArchivesTotal} Lore</strong></div>
              <div><span>Score / Best</span><strong class="bt-tabular">${telemetry.score.toLocaleString()} / ${telemetry.bestScore.toLocaleString()}</strong></div>
            </div>
            <div class="bt-report-subhead">Recent Milestones (${telemetry.milestones.length})</div>
            ${
              recentMilestones.length === 0
                ? '<p class="bt-muted-copy">No milestones recorded yet. Conquer a Trial Peak or evolve to add milestones.</p>'
                : `<ul class="bt-report-milestones">
                    ${recentMilestones
                      .map(
                        (m) => `
                        <li>
                          <strong>${this.escapeHtml(m.title)}</strong>
                          <span class="bt-tabular">${m.altitudeMeters}m · ${formatReportDuration(m.elapsedSeconds)}</span>
                        </li>
                      `,
                      )
                      .join('')}
                  </ul>`
            }
          </section>

          <section class="bt-panel-block bt-report-pane">
            <div class="bt-block-head">
              <span>File Conversion Audit Log (${filteredLogs.length})</span>
              <div class="bt-row-btns">
                <select id="btRepSuiteFilterSel" class="bt-input bt-input-sm" aria-label="Filter conversion logs by tool suite">
                  <option value="all" ${this.reportLogSuiteFilter === 'all' ? 'selected' : ''}>All Suites</option>
                  <option value="image" ${this.reportLogSuiteFilter === 'image' ? 'selected' : ''}>Image Studio</option>
                  <option value="zip" ${this.reportLogSuiteFilter === 'zip' ? 'selected' : ''}>ZIP Studio</option>
                  <option value="pdf-tools" ${this.reportLogSuiteFilter === 'pdf-tools' ? 'selected' : ''}>PDF Toolkit</option>
                  <option value="doc-reader" ${this.reportLogSuiteFilter === 'doc-reader' ? 'selected' : ''}>Doc Reader</option>
                  <option value="converter" ${this.reportLogSuiteFilter === 'converter' ? 'selected' : ''}>Batch Converter</option>
                  <option value="report" ${this.reportLogSuiteFilter === 'report' ? 'selected' : ''}>Reports</option>
                </select>
                <button type="button" class="bt-mini-btn" id="btRepClearLogsBtn" ${this.conversionLogs.length === 0 || this.reportBusy ? 'disabled' : ''}>Clear Logs</button>
              </div>
            </div>
            ${
              filteredLogs.length === 0
                ? '<p class="bt-muted-copy">No file conversions recorded for this filter yet. Convert an image, build/extract a ZIP, edit a PDF, or run Batch Converter to log operations.</p>'
                : `<div class="bt-table-wrap bt-report-log-wrap">
                    <table class="bt-table">
                      <thead>
                        <tr>
                          <th>Time</th>
                          <th>Suite</th>
                          <th>Operation</th>
                          <th>Source</th>
                          <th>Out</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${filteredLogs
                          .slice(0, 60)
                          .map(
                            (log) => `
                            <tr>
                              <td class="bt-tabular">${formatShortTimestamp(log.timestampMs)}</td>
                              <td>${this.escapeHtml(suiteLabelMap[log.suite])}</td>
                              <td>${this.escapeHtml(log.operation)}</td>
                              <td class="bt-td-path">${this.escapeHtml(log.sourceName)}</td>
                              <td class="bt-tabular">${this.escapeHtml(log.targetFormat)} · ${formatFileSize(log.outputBytes)}</td>
                              <td><span class="bt-status-text ${log.status === 'success' ? 'is-ok' : 'is-err'}">${log.status === 'success' ? 'OK' : 'ERR'}</span></td>
                            </tr>
                          `,
                          )
                          .join('')}
                      </tbody>
                    </table>
                  </div>`
            }
          </section>
        </div>
      </div>
    `;

    this.bindSessionReportEvents();
  }

  private bindSessionReportEvents(): void {
    const titleInp = this.stageEl.querySelector<HTMLInputElement>('#btRepTitleInp');
    titleInp?.addEventListener('input', () => {
      this.reportTitle = titleInp.value;
    });

    const callsignInp = this.stageEl.querySelector<HTMLInputElement>('#btRepCallsignInp');
    callsignInp?.addEventListener('input', () => {
      this.reportCallsign = callsignInp.value;
    });

    const pageSel = this.stageEl.querySelector<HTMLSelectElement>('#btRepPageSizeSel');
    pageSel?.addEventListener('change', () => {
      this.reportPageSize = pageSel.value === 'letter' ? 'letter' : 'a4';
    });

    const cultChk = this.stageEl.querySelector<HTMLInputElement>('#btRepIncCultivation');
    cultChk?.addEventListener('change', () => {
      this.reportIncludeCultivation = cultChk.checked;
      this.render();
    });

    const mileChk = this.stageEl.querySelector<HTMLInputElement>('#btRepIncMilestones');
    mileChk?.addEventListener('change', () => {
      this.reportIncludeMilestones = mileChk.checked;
      this.render();
    });

    const logsChk = this.stageEl.querySelector<HTMLInputElement>('#btRepIncLogs');
    logsChk?.addEventListener('change', () => {
      this.reportIncludeLogs = logsChk.checked;
      this.render();
    });

    const suiteSel = this.stageEl.querySelector<HTMLSelectElement>('#btRepSuiteFilterSel');
    suiteSel?.addEventListener('change', () => {
      this.reportLogSuiteFilter = suiteSel.value as 'all' | ConversionLogSuite;
      this.render();
    });

    this.stageEl.querySelector('#btRepRefreshBtn')?.addEventListener('click', () => {
      this.conversionLogs = loadConversionLogs();
      this.setStatus('Refreshed live cultivation telemetry & conversion logs.', 'ok');
      this.render();
    });

    this.stageEl.querySelector('#btRepClearLogsBtn')?.addEventListener('click', () => {
      this.conversionLogs = clearConversionLogs();
      this.setStatus('Cleared stored conversion logs.', 'neutral');
      this.render();
    });

    this.stageEl.querySelector('#btRepExportPdfBtn')?.addEventListener('click', () => {
      void this.exportSessionPdfReport(false);
    });

    this.stageEl.querySelector('#btRepPreviewReaderBtn')?.addEventListener('click', () => {
      void this.exportSessionPdfReport(true);
    });
  }

  private async exportSessionPdfReport(openInReader: boolean): Promise<void> {
    try {
      this.reportBusy = true;
      this.render();
      this.startProgress(
        'report',
        'Generating Session PDF Report',
        'Typesetting cultivation telemetry & conversion audit logs...',
        1,
      );
      await this.yieldFrame();
      this.updateProgress({ percent: 45 });

      const telemetry = this.getTelemetrySnapshot();
      const filteredLogs =
        this.reportLogSuiteFilter === 'all'
          ? this.conversionLogs
          : this.conversionLogs.filter((l) => l.suite === this.reportLogSuiteFilter);

      const pdfBytes = await generateTelemetryAndLogsPdfBytes(telemetry, filteredLogs, {
        reportTitle: this.reportTitle,
        callsign: this.reportCallsign,
        pageSize: this.reportPageSize,
        includeCultivation: this.reportIncludeCultivation,
        includeMilestones: this.reportIncludeMilestones,
        includeConversionLogs: this.reportIncludeLogs,
      });

      const filename = `serpent-peaks-session-report-${this.reportPageSize}.pdf`;
      this.appendConversionLog({
        suite: 'report',
        operation: 'Export Session PDF',
        sourceName: telemetry.stageTitle,
        targetFormat: 'PDF',
        inputBytes: 0,
        outputBytes: pdfBytes.byteLength,
        itemCount: Math.max(1, filteredLogs.length),
        status: 'success',
        detail: `${this.reportPageSize.toUpperCase()} report (${filteredLogs.length} logs)`,
      });

      if (openInReader) {
        this.finishProgressSuccess(
          'report',
          'Report ready in PDF Reader',
          `${filename} (${formatFileSize(pdfBytes.byteLength)})`,
        );
        await this.loadPdfIntoReader(filename, pdfBytes);
        void this.loadPdfIntoToolkitSingle(filename, pdfBytes, false);
        return;
      }

      this.triggerDownload(filename, pdfBytes, 'application/pdf');
      const summary = `${filename} (${formatFileSize(pdfBytes.byteLength)})`;
      this.finishProgressSuccess('report', 'Session PDF report downloaded', summary);
      this.setStatus(`Downloaded ${summary}.`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.finishProgressError('report', 'Report generation failed', msg);
      this.setStatus(`Report generation failed: ${msg}`, 'error');
    } finally {
      this.reportBusy = false;
      this.render();
    }
  }

  // ==================== PROGRESS & SUCCESS ANIMATION HELPERS ====================

  private yieldFrame(): Promise<void> {
    return new Promise((resolve) => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => window.setTimeout(resolve, 16));
      } else {
        window.setTimeout(resolve, 16);
      }
    });
  }

  private clearProgressTimer(): void {
    if (this.progressAutoHideTimer !== null) {
      window.clearTimeout(this.progressAutoHideTimer);
      this.progressAutoHideTimer = null;
    }
  }

  private startProgress(scope: BrowserToolId, title: string, detail: string, totalCount: number): void {
    this.clearProgressTimer();
    this.progressState = {
      phase: 'running',
      scope,
      title,
      detail,
      percent: 4,
      completedCount: 0,
      totalCount: Math.max(0, totalCount),
    };
    this.syncProgressHost();
  }

  private updateProgress(patch: Partial<OperationProgressState>): void {
    this.progressState = {
      ...this.progressState,
      ...patch,
    };
    this.syncProgressHost();
  }

  private finishProgressSuccess(scope: BrowserToolId, title: string, detail: string): void {
    this.clearProgressTimer();
    this.progressState = {
      phase: 'success',
      scope,
      title,
      detail,
      percent: 100,
      completedCount: this.progressState.totalCount || 1,
      totalCount: this.progressState.totalCount || 1,
    };
    this.syncProgressHost();
    this.progressAutoHideTimer = window.setTimeout(() => {
      if (this.progressState.phase === 'success') {
        this.dismissProgress();
      }
    }, 5200);
  }

  private finishProgressError(scope: BrowserToolId, title: string, detail: string): void {
    this.clearProgressTimer();
    this.progressState = {
      phase: 'error',
      scope,
      title,
      detail,
      percent: 100,
      completedCount: this.progressState.completedCount,
      totalCount: this.progressState.totalCount,
    };
    this.syncProgressHost();
  }

  private dismissProgress(): void {
    this.clearProgressTimer();
    this.progressState.phase = 'idle';
    this.progressCardMountedPhase = 'idle';
    if (this.progressHostEl) {
      this.progressHostEl.classList.add('is-hidden');
      this.progressHostEl.innerHTML = '';
    }
  }

  private syncProgressHost(): void {
    if (!this.progressHostEl || this.destroyed) return;
    const { phase, title, detail, percent, completedCount, totalCount } = this.progressState;
    if (phase === 'idle') {
      this.progressCardMountedPhase = 'idle';
      this.progressHostEl.classList.add('is-hidden');
      this.progressHostEl.innerHTML = '';
      return;
    }

    this.progressHostEl.classList.remove('is-hidden');
    const clampedPct = Math.max(0, Math.min(100, Math.round(percent)));
    const summaryText =
      phase === 'success'
        ? '100% Complete'
        : formatProgressSummary(completedCount, totalCount, clampedPct);

    const shouldRemount =
      !this.progressHostEl.querySelector<HTMLElement>('.bt-progress-card') ||
      (phase === 'running' &&
        (this.progressCardMountedPhase === 'success' || this.progressCardMountedPhase === 'error'));
    if (shouldRemount) {
      this.progressHostEl.innerHTML = `
        <div class="bt-progress-card is-${phase}">
          <div class="bt-progress-row">
            <div class="bt-progress-icon" id="btProgIcon"></div>
            <div class="bt-progress-copy">
              <div class="bt-progress-title" id="btProgTitle"></div>
              <div class="bt-progress-detail" id="btProgDetail"></div>
            </div>
            <div class="bt-progress-right">
              <span class="bt-progress-pct bt-tabular" id="btProgPct"></span>
              <button type="button" class="bt-icon-del bt-progress-close" id="btProgCloseBtn" aria-label="Dismiss progress notification">×</button>
            </div>
          </div>
          <div class="bt-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${clampedPct}" id="btProgTrack">
            <div class="bt-progress-fill" id="btProgFill"></div>
          </div>
        </div>
      `;
      this.progressHostEl.querySelector('#btProgCloseBtn')?.addEventListener('click', () => {
        this.dismissProgress();
      });
      this.progressCardMountedPhase = 'idle';
    }

    const cardEl = this.progressHostEl.querySelector<HTMLElement>('.bt-progress-card')!;
    const iconEl = this.progressHostEl.querySelector<HTMLElement>('#btProgIcon')!;
    const titleEl = this.progressHostEl.querySelector<HTMLElement>('#btProgTitle')!;
    const detailEl = this.progressHostEl.querySelector<HTMLElement>('#btProgDetail')!;
    const pctEl = this.progressHostEl.querySelector<HTMLElement>('#btProgPct')!;
    const closeBtn = this.progressHostEl.querySelector<HTMLButtonElement>('#btProgCloseBtn')!;
    const trackEl = this.progressHostEl.querySelector<HTMLElement>('#btProgTrack')!;
    const fillEl = this.progressHostEl.querySelector<HTMLElement>('#btProgFill')!;

    cardEl.className = `bt-progress-card is-${phase}`;
    titleEl.textContent = title;
    detailEl.textContent = detail;
    pctEl.textContent = summaryText;
    closeBtn.classList.toggle('hidden', phase === 'running');
    trackEl.setAttribute('aria-valuenow', String(clampedPct));
    fillEl.style.setProperty('--bt-progress', String(clampedPct / 100));

    if (this.progressCardMountedPhase !== phase) {
      this.progressCardMountedPhase = phase;
      if (phase === 'running') {
        iconEl.innerHTML = '<span class="bt-spinner-ring" aria-hidden="true"></span>';
      } else if (phase === 'success') {
        iconEl.innerHTML = `
          <span class="bt-success-badge" aria-hidden="true">
            <svg class="bt-success-check" viewBox="0 0 24 24">
              <path d="M5 12.5l4.6 4.6L19 7.8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        `;
      } else {
        iconEl.innerHTML = `
          <span class="bt-error-badge" aria-hidden="true">!</span>
        `;
      }
    }
  }

  // ==================== OCRIANANO STUDY ASSISTANT & OCR ====================

  private async loadOcriFileBytes(name: string, bytes: Uint8Array): Promise<void> {
    this.ocriName = name;
    this.ocriBytes = bytes;
    this.ocriBusy = true;
    this.setStatus(`Ocrianano OCR: Processing "${name}"...`, 'neutral');
    this.render();

    try {
      let extractedText = '';
      const ext = getFileExtension(name);
      if (ext === 'pdf') {
        const pdfjsLib = await loadPdfJs();
        const loadingTask = pdfjsLib.getDocument({ data: bytes });
        const pdfDoc = await loadingTask.promise;
        const total = pdfDoc.numPages;
        const pageTexts: string[] = [];
        for (let p = 1; p <= total; p++) {
          const page = await pdfDoc.getPage(p);
          const content = await page.getTextContent();
          const parts: string[] = [];
          for (const item of content.items) {
            if ('str' in item && typeof item.str === 'string') {
              parts.push(item.str);
              if ('hasEOL' in item && item.hasEOL) parts.push('\n');
              else parts.push(' ');
            }
          }
          pageTexts.push(`--- Page ${p} ---\n` + parts.join('').replace(/[ \t]+\n/g, '\n').trim());
        }
        extractedText = pageTexts.join('\n\n');
      } else if (['docx', 'doc'].includes(ext)) {
        const mammoth = (await import('mammoth')).default;
        const res = await mammoth.extractRawText({ arrayBuffer: bytes.buffer as ArrayBuffer });
        extractedText = res.value || '';
      } else if (ext === 'odt') {
        const odtDoc = await extractOdtBytes(bytes);
        extractedText = odtDoc.text;
      } else if (ext === 'rtf') {
        extractedText = stripRtfToText(new TextEncoder().encode(bytes ? String.fromCharCode(...bytes) : '') as unknown as string);
      } else {
        extractedText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      }

      this.ocriText = extractedText.trim() || `(No readable text found in ${name})`;
      this.generateOcriStudyAids();
      this.ocriBusy = false;
      this.setStatus(`Ocrianano successfully extracted and analyzed "${name}" (${this.ocriText.length} chars).`, 'ok');
      this.render();
    } catch (err) {
      this.ocriBusy = false;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Ocrianano OCR failed for "${name}": ${msg}`, 'error');
      this.render();
    }
  }

  private generateOcriStudyAids(): void {
    const text = this.ocriText;
    const lines = text.split('\n').filter((l) => l.trim().length > 0);

    const summaryBullets: string[] = [];
    for (let i = 0; i < Math.min(6, lines.length); i++) {
      const line = lines[i].replace(/^#+\s*/, '').trim();
      if (line.length > 5) {
        summaryBullets.push(`• ${line.slice(0, 120)}${line.length > 120 ? '...' : ''}`);
      }
    }
    if (summaryBullets.length === 0) {
      summaryBullets.push('• Document loaded successfully. Review extracted text for core insights.');
    }
    this.ocriSummary = summaryBullets.join('\n');

    const flashcards: SyncedAnkiCard[] = [];
    for (let i = 0; i < lines.length && flashcards.length < 6; i += Math.max(1, Math.floor(lines.length / 5))) {
      const sentence = lines[i].replace(/^#+\s*/, '').trim();
      if (sentence.length > 15) {
        const words = sentence.split(/\s+/);
        if (words.length > 4) {
          const pivot = Math.floor(words.length / 2);
          const q = `What is the key concept regarding: "${words.slice(0, pivot).join(' ')}..."?`;
          const a = sentence;
          flashcards.push({
            id: deriveStableCardId(q, a, flashcards.length),
            q,
            a,
            tags: ['ocrianano', 'serpent-peaks'],
            flipped: false,
            mastery: 0,
            reviewCount: 0,
            lastRating: null,
            lastReviewedBy: null,
            updatedAtMs: Date.now(),
          });
        }
      }
    }
    if (flashcards.length === 0) {
      const q = 'What is the primary topic of this study note?';
      const a = text.slice(0, 200) || 'General study document.';
      flashcards.push({
        id: deriveStableCardId(q, a, 0),
        q,
        a,
        tags: ['ocrianano', 'serpent-peaks'],
        flipped: false,
        mastery: 0,
        reviewCount: 0,
        lastRating: null,
        lastReviewedBy: null,
        updatedAtMs: Date.now(),
      });
    }
    this.ocriFlashcards = flashcards;
    this.ocriDeckId = `deck_${deriveStableCardId(this.ocriName, flashcards[0].q, flashcards.length)}`;
    this.ocriDeckRevision = 0;
    this.persistOcriDeckSnapshot();

    const quiz: Array<{ q: string; options: string[]; correctIdx: number; selectedIdx: number | null }> = [];
    if (lines.length >= 2) {
      quiz.push({
        q: `Based on the text, what is a primary statement or heading?`,
        options: [
          lines[0].replace(/^#+\s*/, '').slice(0, 80),
          'Unrelated historical theorem',
          'Random placeholder statement',
          'None of the above',
        ],
        correctIdx: 0,
        selectedIdx: null,
      });
    }
    this.ocriQuiz = quiz;
  }

  private persistOcriDeckSnapshot(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const deckName = `Ocrianano :: ${stripFileExtension(this.ocriName || 'Study Notes')}`;
      const payload = {
        deckId: this.ocriDeckId,
        deckName,
        sourceName: this.ocriName,
        cards: this.ocriFlashcards,
        updatedAtMs: Date.now(),
      };
      window.localStorage.setItem(OCRI_LOCAL_DECK_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  }

  private ensureOcriSyncClient(): AnkiDeckSyncClient {
    if (this.ocriSyncClient) return this.ocriSyncClient;
    this.ocriSyncClient = new AnkiDeckSyncClient({
      onStatusChange: (snap) => {
        this.ocriSyncSnapshot = snap;
        if (this.activeTool === 'ocrianano' && !this.destroyed) {
          this.updateOcriSyncStatusUi();
        }
      },
      onRoomList: () => {
        if (this.activeTool === 'ocrianano' && !this.destroyed) {
          this.render();
        }
      },
      onDeckState: (deck, reason) => {
        if (this.destroyed) return;
        if (deck) {
          this.ocriDeckId = deck.deckId;
          this.ocriDeckRevision = deck.revision;
          this.ocriName = deck.sourceName || deck.deckName;
          this.ocriFlashcards = deck.cards.map((c) => ({ ...c, tags: [...c.tags] }));
          this.persistOcriDeckSnapshot();
          if (reason && reason !== 'initial_sync') {
            this.setStatus(reason, 'ok');
          } else if (reason === 'initial_sync') {
            this.setStatus(`Synced "${deck.deckName}" (${deck.cards.length} cards) from Room ${deck.roomCode}.`, 'ok');
          }
          if (this.activeTool === 'ocrianano') {
            this.render();
          }
        } else if (reason === 'initial_sync' && this.ocriFlashcards.length > 0) {
          this.setStatus('Room has no deck yet. Use Push Deck when you want to share your cards.', 'neutral');
        }
      },
      onCardSynced: (payload) => {
        if (this.destroyed) return;
        if (payload.deckId !== this.ocriDeckId) return;
        const idx = this.ocriFlashcards.findIndex((c) => c.id === payload.card.id);
        if (idx !== -1) {
          this.ocriFlashcards[idx] = { ...payload.card, tags: [...payload.card.tags] };
          this.ocriDeckRevision = payload.revision;
          this.persistOcriDeckSnapshot();
          if (this.activeTool === 'ocrianano') {
            this.render();
          }
        }
      },
      onError: (message) => {
        if (!this.destroyed) {
          this.setStatus(`Anki WebSocket Sync: ${message}`, 'error');
        }
      },
    });
    this.ocriSyncSnapshot = this.ocriSyncClient.getSnapshot();
    return this.ocriSyncClient;
  }

  private initOcriSyncIfNeeded(): void {
    const stored = readStoredActiveArenaRoom();
    if (stored && !this.ocriSyncRoomInput) {
      this.ocriSyncRoomInput = stored.roomCode;
      this.ocriSyncPeerName = stored.playerName || this.ocriSyncPeerName;
    }
    // Merely opening a local study tool should not join a room or share cards.

  }

  private connectOcriSyncRoom(roomCodeRaw: string): void {
    const code = normalizeRoomCode(roomCodeRaw);
    if (!code) {
      this.setStatus('Enter a valid Battle Room code (e.g. from the 1v1 Arena Lobby) to sync.', 'error');
      return;
    }
    this.ocriSyncRoomInput = code;
    const client = this.ensureOcriSyncClient();
    writeStoredActiveArenaRoom(code, this.ocriSyncPeerName);
    client.connectAndSubscribe(code, this.ocriSyncPeerName || 'Scholar');
    this.render();
  }

  private pushOcriDeckToBattleRoom(): boolean {
    const client = this.ocriSyncClient;
    if (!client) return false;
    const snap = client.getSnapshot();
    if (!snap.roomCode || this.ocriFlashcards.length === 0) return false;
    const deckName = `Ocrianano :: ${stripFileExtension(this.ocriName || 'Study Notes')}`;
    return client.pushDeck({
      deckId: this.ocriDeckId,
      deckName,
      sourceName: this.ocriName,
      cards: this.ocriFlashcards,
      updatedAtMs: Date.now(),
    });
  }

  private applyLocalOcriCardRating(cardIdx: number, rating: AnkiStudyRating): void {
    const card = this.ocriFlashcards[cardIdx];
    if (!card) return;
    const now = Date.now();
    if (rating === 'again') card.mastery = 0;
    else if (rating === 'hard') card.mastery = Math.max(1, card.mastery);
    else if (rating === 'good') card.mastery = Math.min(5, card.mastery + 1);
    else if (rating === 'easy') card.mastery = Math.min(5, card.mastery + 2);
    card.reviewCount += 1;
    card.lastRating = rating;
    card.lastReviewedBy = this.ocriSyncPeerName || 'Scholar';
    card.updatedAtMs = now;
    this.persistOcriDeckSnapshot();
    this.ocriSyncClient?.studyCard({
      deckId: this.ocriDeckId,
      cardId: card.id,
      flipped: card.flipped,
      rating,
      updatedAtMs: now,
    });
    this.render();
  }

  private updateOcriSyncStatusUi(): void {
    const badge = this.stageEl.querySelector<HTMLElement>('#ocriWsStatusBadge');
    const note = this.stageEl.querySelector<HTMLElement>('#ocriWsNoteText');
    const snap = this.ocriSyncSnapshot;
    if (!badge || !snap) return;
    badge.className = `bt-ocri-ws-badge is-${snap.status}`;
    badge.textContent =
      snap.status === 'connected' && snap.roomCode
        ? `WS Live · Room ${snap.roomCode} (${snap.peerCount} synced)`
        : snap.status === 'connecting' || snap.status === 'reconnecting'
          ? `WS ${snap.status}...`
          : 'WS Offline';
    if (note) {
      note.textContent = snap.lastEventNote;
    }
  }

  private async exportOcriStudyPdf(): Promise<void> {
    try {
      this.setStatus('Ocrianano: Exporting study guide PDF...', 'neutral');
      const content =
        `OCRIANANO STUDY GUIDE & NOTES\n` +
        `Source Document: ${this.ocriName}\n` +
        `Generated: ${new Date().toLocaleString()}\n\n` +
        `=== SMART SUMMARY ===\n${this.ocriSummary}\n\n` +
        `=== STUDY FLASHCARDS ===\n` +
        this.ocriFlashcards.map((f, idx) => `Q${idx + 1}: ${f.q}\nA${idx + 1}: ${f.a}\n`).join('\n') +
        `\n=== EXTRACTED TEXT ===\n${this.ocriText}`;

      const pdfBytes = await exportTextToPdfBytes(`Ocrianano Study Guide - ${this.ocriName}`, content, {
        pageSize: 'letter',
        fontSize: 10,
      });
      const blob = new Blob([this.toBlobPart(pdfBytes)], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${stripFileExtension(this.ocriName)}-ocrianano-study-guide.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      this.setStatus(`Exported Ocrianano study guide PDF successfully.`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Export study PDF failed: ${msg}`, 'error');
    }
  }

  private async exportOcriAnkiApkg(): Promise<void> {
    if (this.ocriFlashcards.length === 0) {
      this.setStatus('Generate or load flashcards before exporting an Anki (.apkg) deck.', 'error');
      return;
    }
    try {
      this.ocriBusy = true;
      this.render();
      this.setStatus('Ocrianano: Packaging Anki deck (.apkg)...', 'neutral');
      await this.yieldFrame();
      const { buildAnkiApkgBytes } = await import('../ankiExport');

      const deckName = `Ocrianano :: ${stripFileExtension(this.ocriName || 'Study Notes')}`;
      const fileName = `${stripFileExtension(this.ocriName || 'study-notes')}-ocrianano-deck.apkg`;
      const result = await buildAnkiApkgBytes({
        deckName,
        cards: this.ocriFlashcards.map((fc) => ({
          q: fc.q,
          a: fc.a,
          tags: ['ocrianano', 'serpent-peaks'],
        })),
      });

      this.triggerDownload(fileName, result.bytes, 'application/apkg');
      this.appendConversionLog({
        suite: 'doc-reader',
        operation: 'Ocrianano Anki Export',
        sourceName: this.ocriName,
        targetFormat: 'APKG',
        inputBytes: new TextEncoder().encode(this.ocriText).byteLength,
        outputBytes: result.bytes.byteLength,
        itemCount: result.cardCount,
        status: 'success',
        detail: `Exported ${result.cardCount} flashcards to ${fileName}`,
      });
      this.setStatus(
        `Exported ${result.cardCount} flashcards to ${fileName} (${formatFileSize(result.bytes.byteLength)}).`,
        'ok',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Anki (.apkg) export failed: ${msg}`, 'error');
    } finally {
      this.ocriBusy = false;
      this.render();
    }
  }

  private renderOcriStage(): void {
    const syncSnap = this.ocriSyncSnapshot ?? this.ocriSyncClient?.getSnapshot() ?? {
      status: 'disconnected' as const,
      roomCode: '',
      peerName: this.ocriSyncPeerName,
      peerCount: 0,
      roomExists: false,
      lastEventNote: 'Enter a Battle Room code to sync Anki flashcards live',
      openRooms: [],
    };
    const isSynced = syncSnap.status === 'connected' && Boolean(syncSnap.roomCode);
    const stats = computeDeckMasteryStats({
      roomCode: syncSnap.roomCode || 'LOCAL',
      deckId: this.ocriDeckId,
      deckName: this.ocriName,
      sourceName: this.ocriName,
      revision: this.ocriDeckRevision,
      updatedAtMs: Date.now(),
      lastSyncedBy: this.ocriSyncPeerName,
      cards: this.ocriFlashcards,
    });

    this.stageEl.innerHTML = `
      <div class="bt-ocri-workspace">
        <header class="bt-ocri-header">
          <div class="bt-ocri-title-box">
            <h2>Practice &amp; notes</h2>
            <p>Open study material to extract readable text and make local practice cards. Scanned images may need OCR; the summaries are rule-based, not AI answers.</p>
          </div>
          <div class="bt-ocri-actions">
            <input type="file" id="ocriFileInput" class="hidden" accept=".pdf,.txt,.md,.docx,.odt,.rtf" />
            <button type="button" class="bt-primary-btn" id="ocriUploadBtn">Open study file</button>
            <button type="button" class="bt-ghost-btn" id="ocriExportPdfBtn" ${!this.ocriText ? 'disabled' : ''}>Export study PDF</button>
            <button type="button" class="bt-ghost-btn" id="ocriExportAnkiBtn" ${this.ocriFlashcards.length === 0 || this.ocriBusy ? 'disabled' : ''}>Export Anki (.apkg)</button>
          </div>
        </header>

        <details class="bt-practice-share" ${this.practiceSharingOpen||isSynced?'open':''}><summary>Study with friends ${isSynced?'· connected':''}</summary><p>Join a room to receive its shared deck. Use Push Deck to share yours.</p><section class="bt-ocri-sync-bar" aria-label="Room study card sync">
          <div class="bt-ocri-sync-left">
            <span class="bt-ocri-ws-badge is-${syncSnap.status}" id="ocriWsStatusBadge">${
              isSynced
                ? `WS Live · Room ${this.escapeHtml(syncSnap.roomCode)} (${syncSnap.peerCount} synced)`
                : syncSnap.status === 'connecting' || syncSnap.status === 'reconnecting'
                  ? `WS ${syncSnap.status}...`
                  : 'WS Offline'
            }</span>
            <span class="bt-ocri-ws-note" id="ocriWsNoteText">${this.escapeHtml(syncSnap.lastEventNote)}</span>
          </div>
          <div class="bt-ocri-sync-controls">
            <input
              type="text"
              id="ocriSyncPeerNameInput"
              class="bt-ocri-sync-input is-name"
              maxlength="22"
              placeholder="Study Name"
              value="${this.escapeHtml(this.ocriSyncPeerName)}"
            />
            <input
              type="text"
              id="ocriSyncRoomInput"
              class="bt-ocri-sync-input"
              maxlength="8"
              placeholder="Room Code"
              value="${this.escapeHtml(this.ocriSyncRoomInput || syncSnap.roomCode)}"
            />
            <button type="button" class="bt-primary-btn bt-ocri-sync-btn" id="ocriWsConnectBtn">${
              syncSnap.roomCode && normalizeRoomCode(this.ocriSyncRoomInput || syncSnap.roomCode) === syncSnap.roomCode
                ? 'Re-Sync Room'
                : 'Sync Room'
            }</button>
            ${
              syncSnap.roomCode
                ? `<button type="button" class="bt-ghost-btn" id="ocriWsPushDeckBtn" ${this.ocriFlashcards.length === 0 ? 'disabled' : ''}>Push Deck</button>
                   <button type="button" class="bt-ghost-btn" id="ocriWsDisconnectBtn">Disconnect</button>`
                : `<button type="button" class="bt-ghost-btn" id="ocriWsRefreshRoomsBtn">Find Rooms</button>`
            }
          </div>
          ${
            syncSnap.openRooms.length > 0
              ? `<div class="bt-ocri-room-pills">
                  <span class="bt-ocri-room-pills-label">Live Battle Rooms:</span>
                  ${syncSnap.openRooms
                    .slice(0, 5)
                    .map(
                      (r) => `<button type="button" class="bt-ocri-room-pill ${syncSnap.roomCode === r.roomCode ? 'is-active' : ''}" data-ocri-pick-room="${this.escapeHtml(r.roomCode)}">
                        ${this.escapeHtml(r.roomCode)} · ${this.escapeHtml(r.hostName)} (${r.playerCount}/2${r.ankiCardCount ? ` · ${r.ankiCardCount} cards` : ''})
                      </button>`,
                    )
                    .join('')}
                </div>`
              : ''
          }
        </section></details>

        <div class="bt-ocri-meta-bar">
          <span class="bt-ocri-doc-badge">Current: <strong>${this.escapeHtml(this.ocriName)}</strong></span>
          <span class="bt-ocri-stat">${this.ocriText.length} chars · ${this.ocriFlashcards.length} flashcards (${stats.mastered}/${stats.total} mastered) · ${this.ocriQuiz.length} quiz questions</span>
        </div>

        <nav class="bt-ocri-tabs">
          <button type="button" class="bt-tab-btn ${this.ocriActiveTab === 'summary' ? 'is-active' : ''}" data-ocri-tab="summary">Summary</button>
          <button type="button" class="bt-tab-btn ${this.ocriActiveTab === 'flashcards' ? 'is-active' : ''}" data-ocri-tab="flashcards">Flashcards (${this.ocriFlashcards.length})</button>
          <button type="button" class="bt-tab-btn ${this.ocriActiveTab === 'quiz' ? 'is-active' : ''}" data-ocri-tab="quiz">Practice quiz (${this.ocriQuiz.length})</button>
          <button type="button" class="bt-tab-btn ${this.ocriActiveTab === 'text' ? 'is-active' : ''}" data-ocri-tab="text">Extracted text</button>
        </nav>

        <section class="bt-ocri-content-card" id="ocriContentArea">
          ${this.renderOcriTabContent()}
        </section>
      </div>
    `;

    const fileInput = this.stageEl.querySelector<HTMLInputElement>('#ocriFileInput')!;
    this.stageEl.querySelector('#ocriUploadBtn')?.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      if (fileInput.files && fileInput.files[0]) {
        const f = fileInput.files[0];
        void f.arrayBuffer().then((buf) => {
          void this.loadOcriFileBytes(f.name, new Uint8Array(buf));
        });
      }
      fileInput.value = '';
    });

    const roomInput = this.stageEl.querySelector<HTMLInputElement>('#ocriSyncRoomInput');
    roomInput?.addEventListener('input', () => {
      this.ocriSyncRoomInput = normalizeRoomCode(roomInput.value);
      roomInput.value = this.ocriSyncRoomInput;
    });
    roomInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.connectOcriSyncRoom(roomInput.value);
      }
    });

    const peerInput = this.stageEl.querySelector<HTMLInputElement>('#ocriSyncPeerNameInput');
    peerInput?.addEventListener('input', () => {
      this.ocriSyncPeerName = peerInput.value.slice(0, 22);
    });

    this.stageEl.querySelector<HTMLDetailsElement>('.bt-practice-share')?.addEventListener('toggle',event=>{
      const el=event.currentTarget as HTMLDetailsElement;
      if(el.isConnected)this.practiceSharingOpen=el.open;
    });
    this.stageEl.querySelector('#ocriWsConnectBtn')?.addEventListener('click', () => {
      this.connectOcriSyncRoom(roomInput?.value || this.ocriSyncRoomInput || syncSnap.roomCode);
    });

    this.stageEl.querySelector('#ocriWsPushDeckBtn')?.addEventListener('click', () => {
      if (this.pushOcriDeckToBattleRoom()) {
        this.setStatus(`Pushed "${this.ocriName}" (${this.ocriFlashcards.length} cards) to Room ${syncSnap.roomCode}.`, 'ok');
      }
    });

    this.stageEl.querySelector('#ocriWsDisconnectBtn')?.addEventListener('click', () => {
      this.ocriSyncClient?.disconnect();
      this.ocriSyncRoomInput = '';
      writeStoredActiveArenaRoom(null);
      this.render();
    });

    this.stageEl.querySelector('#ocriWsRefreshRoomsBtn')?.addEventListener('click', () => {
      this.ensureOcriSyncClient().requestOpenRooms();
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-ocri-pick-room]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.ocriPickRoom;
        if (code) this.connectOcriSyncRoom(code);
      });
    });

    this.stageEl.querySelector('#ocriExportPdfBtn')?.addEventListener('click', () => {
      void this.exportOcriStudyPdf();
    });

    this.stageEl.querySelector('#ocriExportAnkiBtn')?.addEventListener('click', () => {
      void this.exportOcriAnkiApkg();
    });

    this.stageEl.querySelector('#ocriTabExportAnkiBtn')?.addEventListener('click', () => {
      void this.exportOcriAnkiApkg();
    });

    this.stageEl.querySelector('#ocriToggleAddCardBtn')?.addEventListener('click', () => {
      this.ocriAddCardOpen = !this.ocriAddCardOpen;
      this.render();
    });

    this.stageEl.querySelector('#ocriSaveNewCardBtn')?.addEventListener('click', () => {
      const qEl = this.stageEl.querySelector<HTMLInputElement>('#ocriNewCardQ');
      const aEl = this.stageEl.querySelector<HTMLInputElement>('#ocriNewCardA');
      const q = (qEl?.value || '').trim();
      const a = (aEl?.value || '').trim();
      if (!q || !a) {
        this.setStatus('Enter both a question and answer to add a flashcard.', 'error');
        return;
      }
      const nextCard: SyncedAnkiCard = {
        id: deriveStableCardId(q, a, this.ocriFlashcards.length),
        q,
        a,
        tags: ['ocrianano', 'custom'],
        flipped: false,
        mastery: 0,
        reviewCount: 0,
        lastRating: null,
        lastReviewedBy: this.ocriSyncPeerName || 'Scholar',
        updatedAtMs: Date.now(),
      };
      this.ocriFlashcards.push(nextCard);
      this.ocriAddCardOpen = false;
      this.persistOcriDeckSnapshot();
      this.setStatus('Added flashcard. Use Push Deck to share it with the room.', 'ok');
      this.render();
    });

    this.stageEl.querySelectorAll('[data-ocri-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.ocriActiveTab = (btn as HTMLElement).dataset.ocriTab as typeof this.ocriActiveTab;
        this.render();
      });
    });

    this.stageEl.querySelectorAll<HTMLElement>('.ocri-flashcard').forEach((cardEl) => {
      cardEl.addEventListener('click', (e) => {
        if ((e.target as HTMLElement)?.closest('[data-ocri-rate]')) return;
        const idx = Number(cardEl.dataset.cardIdx);
        const card = Number.isFinite(idx) ? this.ocriFlashcards[idx] : undefined;
        if (card) {
          card.flipped = !card.flipped;
          card.updatedAtMs = Date.now();
          card.lastReviewedBy = this.ocriSyncPeerName || 'Scholar';
          this.persistOcriDeckSnapshot();
          this.ocriSyncClient?.studyCard({
            deckId: this.ocriDeckId,
            cardId: card.id,
            flipped: card.flipped,
            updatedAtMs: card.updatedAtMs,
          });
          this.render();
        }
      });
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-ocri-rate]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.cardIdx);
        const rating = btn.dataset.ocriRate as AnkiStudyRating;
        if (Number.isFinite(idx) && rating) {
          this.applyLocalOcriCardRating(idx, rating);
        }
      });
    });

    this.stageEl.querySelectorAll('.ocri-quiz-option').forEach((opt) => {
      opt.addEventListener('click', () => {
        const qIdx = Number((opt as HTMLElement).dataset.qIdx);
        const optIdx = Number((opt as HTMLElement).dataset.optIdx);
        if (Number.isFinite(qIdx) && Number.isFinite(optIdx) && this.ocriQuiz[qIdx]) {
          this.ocriQuiz[qIdx].selectedIdx = optIdx;
          this.render();
        }
      });
    });
  }

  private renderOcriTabContent(): string {
    if (this.ocriBusy) {
      return `<div class="bt-empty-state"><div class="bt-spinner"></div><p>Ocrianano is extracting text and analyzing study concepts...</p></div>`;
    }

    if (this.ocriActiveTab === 'summary') {
      return `
        <div class="bt-ocri-panel-inner">
          <h3>Key Concepts &amp; Summary</h3>
          <p class="bt-sub">Automatically synthesized from "${this.escapeHtml(this.ocriName)}"</p>
          <div class="bt-ocri-summary-box">
            ${this.escapeHtml(this.ocriSummary).replace(/\n/g, '<br/>')}
          </div>
        </div>
      `;
    }

    if (this.ocriActiveTab === 'flashcards') {
      if (this.ocriFlashcards.length === 0) {
        return `<div class="bt-empty-state"><p>No flashcards generated yet. Load a study document to begin.</p></div>`;
      }
      return `
        <div class="bt-ocri-panel-inner">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <h3>Study Flashcards (Click card to flip · Rate to sync mastery live)</h3>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="bt-ghost-btn" id="ocriToggleAddCardBtn">+ Add Card</button>
              <button type="button" class="bt-ghost-btn" id="ocriTabExportAnkiBtn" ${this.ocriBusy ? 'disabled' : ''}>Export Deck (.apkg)</button>
            </div>
          </div>
          ${
            this.ocriAddCardOpen
              ? `<div class="bt-ocri-add-card-form">
                  <input type="text" id="ocriNewCardQ" class="bt-ocri-sync-input" placeholder="Question / Prompt..." maxlength="400" />
                  <input type="text" id="ocriNewCardA" class="bt-ocri-sync-input" placeholder="Answer / Concept..." maxlength="800" />
                  <button type="button" class="bt-primary-btn" id="ocriSaveNewCardBtn">Save &amp; Sync Card</button>
                </div>`
              : ''
          }
          <div class="bt-flashcard-grid">
            ${this.ocriFlashcards
              .map(
                (fc, idx) => `
              <div class="ocri-flashcard ${fc.flipped ? 'is-flipped' : ''} ${fc.mastery >= 3 ? 'is-mastered' : ''}" data-card-idx="${idx}">
                <div class="ocri-card-face ocri-card-front">
                  <div class="ocri-card-head">
                    <span class="ocri-card-badge">Card ${idx + 1}</span>
                    <span class="ocri-card-mastery" title="Mastery ${fc.mastery}/5">★ ${fc.mastery}/5</span>
                  </div>
                  <p>${this.escapeHtml(fc.q)}</p>
                  <div class="ocri-card-foot">
                    <span class="ocri-flip-hint">Click to reveal answer</span>
                    ${fc.lastReviewedBy ? `<span class="ocri-peer-tag">${this.escapeHtml(fc.lastReviewedBy)}</span>` : ''}
                  </div>
                </div>
                <div class="ocri-card-face ocri-card-back">
                  <div class="ocri-card-head">
                    <span class="ocri-card-badge">Answer ${idx + 1}</span>
                    <span class="ocri-card-mastery">Reviews: ${fc.reviewCount}</span>
                  </div>
                  <p>${this.escapeHtml(fc.a)}</p>
                  <div class="ocri-rate-row">
                    <button type="button" class="ocri-rate-btn is-again" data-card-idx="${idx}" data-ocri-rate="again">Again</button>
                    <button type="button" class="ocri-rate-btn is-hard" data-card-idx="${idx}" data-ocri-rate="hard">Hard</button>
                    <button type="button" class="ocri-rate-btn is-good" data-card-idx="${idx}" data-ocri-rate="good">Good</button>
                    <button type="button" class="ocri-rate-btn is-easy" data-card-idx="${idx}" data-ocri-rate="easy">Easy</button>
                  </div>
                </div>
              </div>
            `,
              )
              .join('')}
          </div>
        </div>
      `;
    }

    if (this.ocriActiveTab === 'quiz') {
      if (this.ocriQuiz.length === 0) {
        return `<div class="bt-empty-state"><p>No quiz questions available for this document.</p></div>`;
      }
      return `
        <div class="bt-ocri-panel-inner">
          <h3>Interactive Practice Quiz</h3>
          <div class="bt-quiz-list">
            ${this.ocriQuiz
              .map(
                (q, qIdx) => `
              <div class="bt-quiz-item">
                <p class="bt-quiz-q"><strong>Q${qIdx + 1}.</strong> ${this.escapeHtml(q.q)}</p>
                <div class="bt-quiz-options">
                  ${q.options
                    .map((opt, optIdx) => {
                      const isSelected = q.selectedIdx === optIdx;
                      const isCorrect = optIdx === q.correctIdx;
                      let btnClass = 'bt-quiz-option';
                      if (q.selectedIdx !== null) {
                        if (isCorrect) btnClass += ' is-correct';
                        else if (isSelected && !isCorrect) btnClass += ' is-wrong';
                      }
                      if (isSelected) btnClass += ' is-selected';
                      return `
                      <button type="button" class="${btnClass}" data-q-idx="${qIdx}" data-opt-idx="${optIdx}">
                        ${String.fromCharCode(65 + optIdx)}. ${this.escapeHtml(opt)}
                      </button>
                    `;
                    })
                    .join('')}
                </div>
                ${
                  q.selectedIdx !== null
                    ? `<p class="bt-quiz-feedback ${q.selectedIdx === q.correctIdx ? 'is-ok' : 'is-err'}">
                    ${q.selectedIdx === q.correctIdx ? '✓ Correct! Great job.' : '✗ Incorrect. Try reviewing the summary.'}
                  </p>`
                    : ''
                }
              </div>
            `,
              )
              .join('')}
          </div>
        </div>
      `;
    }

    return `
      <div class="bt-ocri-panel-inner">
        <h3>Extracted Text (OCR &amp; Document Parsing)</h3>
        <textarea class="bt-ocri-textarea" readonly rows="18">${this.escapeHtml(this.ocriText)}</textarea>
      </div>
    `;
  }

  // ==================== SHARED UTILITIES ====================

  private pickTempFiles(accept: string, multiple: boolean, onSelect: (files: File[]) => void): void {
    const tmp = document.createElement('input');
    tmp.type = 'file';
    tmp.accept = accept;
    tmp.multiple = multiple;
    tmp.className = 'hidden';
    document.body.appendChild(tmp);
    tmp.addEventListener('change', () => {
      const files = tmp.files ? Array.from(tmp.files) : [];
      tmp.remove();
      if (files.length > 0) onSelect(files);
    });
    tmp.click();
  }

  private toBlobPart(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
    const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
    copy.set(bytes);
    return copy;
  }

  private triggerDownload(filename: string, bytes: Uint8Array, mimeType: string): void {
    const blob = new Blob([this.toBlobPart(bytes)], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  private escapeHtml(raw: string): string {
    return String(raw ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  public destroy(): void {
    this.flushPdfStudy();
    this.cancelReaderOcr();
    this.readerOcrCache.clear();
    window.removeEventListener('pagehide',this.flushPdfStudyOnHide);
    this.readerPassageSeq++;
    this.readerLoadSeq++;
    this.readerSearchSeq++;
    this.cancelReaderPaint();
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearProgressTimer();
    this.ocriSyncClient?.destroy();
    this.ocriSyncClient = null;
    if (this.pdfWmPreviewDebounceTimer !== null) {
      window.clearTimeout(this.pdfWmPreviewDebounceTimer);
      this.pdfWmPreviewDebounceTimer = null;
    }
    if (this.pdfWmPreviewRafId !== null) {
      window.cancelAnimationFrame(this.pdfWmPreviewRafId);
      this.pdfWmPreviewRafId = null;
    }
    for (const item of this.imageQueue) {
      URL.revokeObjectURL(item.bitmapUrl);
    }
    this.imageQueue = [];
    if (this.readerPdfDoc) {
      this.readerPdfDoc = null;
    }
    if (this.readerPdfTask) {
      void this.readerPdfTask.destroy().catch(()=>{});
      this.readerPdfTask = null;
    }
  }
}
