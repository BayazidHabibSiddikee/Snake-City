import JSZip from 'jszip';
import mammoth from 'mammoth';
import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import * as XLSX from 'xlsx';
import {
  type BrowserToolId,
  type SpreadsheetSheetData,
  type ZipInspectEntry,
  buildZipBytes,
  computeSavingsLabel,
  detectToolForFilename,
  encodePngsToIco,
  exportTextToPdfBytes,
  extractOdtBytes,
  extractZipEntryBytes,
  formatFileSize,
  getFileExtension,
  imagesToPdfBytes,
  inspectZipBytes,
  isBrowserToolsUrl,
  mergePdfBytes,
  parseOdtXmlContent,
  parsePageRanges,
  parseSpreadsheetBytes,
  parseToolsRoute,
  renderMarkdownToSafeHtml,
  rotatePdfBytes,
  sanitizeHtmlFragment,
  splitPdfBytes,
  splitPdfEveryPageBytes,
  spreadsheetRowsToCsv,
  stripFileExtension,
  stripRtfToText,
  watermarkAndCompressPdfBytes,
} from '../browserTools';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type ImageFormat = 'image/png' | 'image/jpeg' | 'image/webp' | 'ico' | 'pdf';
type ImageFilter = 'none' | 'grayscale' | 'sepia' | 'invert' | 'contrast';
type PdfToolMode = 'merge' | 'split' | 'rotate' | 'img2pdf' | 'pdf2img' | 'watermark';
type PdfTheme = 'paper' | 'sepia' | 'night';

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
}

export interface BrowserToolsWorkspaceCallbacks {
  onStatus?: (msg: string) => void;
  onToolRouteChange?: (toolId: BrowserToolId) => void;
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

  // ZIP Archive Studio state
  private zipArchiveName = 'archive.zip';
  private zipEntries: ZipEditableEntry[] = [];
  private zipCompression = 6;
  private zipSearchQuery = '';
  private zipRenamingPath: string | null = null;
  private zipNewFolderOpen = false;
  private zipSelectedPaths = new Set<string>();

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
  private pdfWatermarkText = 'CONFIDENTIAL';
  private pdfWatermarkOpacity = 0.22;
  private pdfWatermarkSize = 42;
  private pdfMetaTitle = '';
  private pdfMetaAuthor = '';
  private pdfStripMeta = false;
  private pdfToolBusy = false;

  // PDF Reader state
  private readerPdfName = '';
  private readerPdfBytes: Uint8Array | null = null;
  private readerPdfTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
  private readerPdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
  private readerPageNum = 1;
  private readerTotalPages = 0;
  private readerZoom: number | 'fit' = 'fit';
  private readerRotation = 0;
  private readerTheme: PdfTheme = 'paper';
  private readerShowThumbs = true;
  private readerSearchQuery = '';
  private readerSearchMatches: Array<{ page: number; count: number }> = [];
  private readerSearchMatchIdx = -1;
  private readerPageTexts = new Map<number, string>();
  private readerRenderSeq = 0;

  // Document Reader state
  private docState: LoadedDocumentState | null = null;

  // Multi-File Batch Converter state
  private converterQueue: ConverterQueueItem[] = [];
  private converterTargetImage: 'webp' | 'png' | 'jpeg' = 'webp';
  private converterTargetDoc: 'pdf' | 'html' | 'txt' | 'md' = 'pdf';
  private converterBusy = false;

  // Status banner
  private statusText = 'Drop any image, ZIP archive, PDF, or office document to begin.';
  private statusTone: 'neutral' | 'ok' | 'error' = 'neutral';

  private fileInputEl!: HTMLInputElement;
  private folderAddInputEl!: HTMLInputElement;
  private sidebarNavEl!: HTMLElement;
  private topMetaEl!: HTMLElement;
  private statusBannerEl!: HTMLElement;
  private stageEl!: HTMLElement;

  constructor(host: HTMLElement, callbacks: BrowserToolsWorkspaceCallbacks = {}) {
    this.host = host;
    this.callbacks = callbacks;
    this.mountShell();
    this.render();
  }

  public getActiveTool(): BrowserToolId {
    return this.activeTool;
  }

  public setActiveTool(tool: BrowserToolId, notify = false): void {
    if (this.activeTool === tool) return;
    this.activeTool = tool;
    this.render();
    if (notify) {
      this.callbacks.onToolRouteChange?.(tool);
    }
  }

  public async openFiles(fileList: FileList | File[]): Promise<void> {
    const files = Array.from(fileList);
    if (files.length === 0) return;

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

    // If user is in PDF Toolkit Merge or Images->PDF, append directly to that queue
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
      void this.loadPdfIntoToolkitSingle(name, bytes, false);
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

    this.setStatus(`Unsupported extension for "${name}". Try opening in Document Reader or adding to a ZIP archive.`, 'error');
    this.render();
  }

  private mountShell(): void {
    this.host.innerHTML = `
      <div class="bt-workspace" id="btWorkspaceRoot">
        <aside class="bt-sidebar" aria-label="Browser Tool Suites">
          <div class="bt-sidebar-head">
            <span class="bt-sidebar-title">File &amp; Document Suite</span>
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
    };
    this.fileInputEl.accept = acceptMap[this.activeTool] ?? '';
    this.fileInputEl.click();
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
      { id: 'overview', label: 'All Tools' },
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
        label: 'PDF Reader',
        count: this.readerTotalPages > 0 ? `${this.readerTotalPages}p` : undefined,
      },
      { id: 'doc-reader', label: 'Document Reader' },
      {
        id: 'converter',
        label: 'Batch Converter',
        count: this.converterQueue.length > 0 ? String(this.converterQueue.length) : undefined,
      },
    ];

    this.sidebarNavEl.innerHTML = navItems
      .map(
        (item) => `
          <button
            type="button"
            class="bt-nav-btn ${this.activeTool === item.id ? 'is-active' : ''}"
            data-tool-id="${item.id}"
          >
            <span>${item.label}</span>
            ${item.count ? `<span class="bt-nav-count">${item.count}</span>` : ''}
          </button>
        `,
      )
      .join('');

    this.renderTopMeta();
    this.statusBannerEl.textContent = this.statusText;
    this.statusBannerEl.className = `bt-status-banner is-${this.statusTone}`;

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
    }
  }

  private renderTopMeta(): void {
    const titleMap: Record<BrowserToolId, string> = {
      overview: 'Portal File & Document Workbench',
      image: 'Image Converter & Transform Studio',
      zip: 'ZIP Archive Inspector & Builder',
      'pdf-tools': 'PDF Toolkit · Merge, Split, Rotate, Convert & Watermark',
      'pdf-reader': 'PDF Document Reader',
      'doc-reader': 'Document Reader & Format Converter',
      converter: 'Multi-File Batch Format Converter',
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
      <div class="bt-overview">
        <div class="bt-dropzone" id="btOverviewDropBtn" tabindex="0" role="button" aria-label="Drop or select any supported file">
          <div class="bt-drop-title">Drop files here or click to open</div>
          <div class="bt-drop-sub">Images (PNG, JPEG, WebP, SVG, ICO) · Archives (ZIP) · PDF · Office &amp; Text (DOCX, ODT, XLSX, CSV, Markdown, RTF, TXT)</div>
        </div>

        <div class="bt-tool-grid">
          <div class="bt-tool-card">
            <div class="bt-card-head">
              <h3>Image Converter &amp; Studio</h3>
              <span class="bt-card-meta">PNG · JPEG · WebP · ICO · PDF</span>
            </div>
            <p class="bt-card-desc">Convert image formats, generate multi-resolution Windows ICO favicons, resize with aspect lock, rotate, apply color tones, or batch export as ZIP.</p>
            <button type="button" class="bt-ghost-btn" data-launch-tool="image">Open Image Studio</button>
          </div>

          <div class="bt-tool-card">
            <div class="bt-card-head">
              <h3>ZIP Archive Studio</h3>
              <span class="bt-card-meta">Inspect · Batch Extract · Build</span>
            </div>
            <p class="bt-card-desc">Inspect archive contents, batch extract selected files or folders, adjust Deflate compression level, add entries, or open items straight in the readers.</p>
            <button type="button" class="bt-ghost-btn" data-launch-tool="zip">Open ZIP Studio</button>
          </div>

          <div class="bt-tool-card">
            <div class="bt-card-head">
              <h3>PDF Toolkit</h3>
              <span class="bt-card-meta">Merge · Split · Rotate · Render</span>
            </div>
            <p class="bt-card-desc">Merge multiple PDFs, extract page ranges, split every page into a ZIP, rotate pages, convert images to PDF, render PDF pages to PNG/JPEG, and watermark.</p>
            <button type="button" class="bt-ghost-btn" data-launch-tool="pdf-tools">Open PDF Toolkit</button>
          </div>

          <div class="bt-tool-card">
            <div class="bt-card-head">
              <h3>PDF Document Reader</h3>
              <span class="bt-card-meta">Thumbnails · Search · Text Export</span>
            </div>
            <p class="bt-card-desc">Crisp HiDPI page viewer with fit-width zoom, thumbnails sidebar, Paper/Sepia/Night themes, full-document text search, and plain text extraction.</p>
            <button type="button" class="bt-ghost-btn" data-launch-tool="pdf-reader">Open PDF Reader</button>
          </div>

          <div class="bt-tool-card">
            <div class="bt-card-head">
              <h3>Document Reader &amp; Converter</h3>
              <span class="bt-card-meta">DOCX · ODT · XLSX · CSV · MD</span>
            </div>
            <p class="bt-card-desc">Read Word, OpenDocument, Excel, CSV, Markdown, RTF, and text files cleanly offline, then convert and export to PDF, HTML, TXT, or CSV.</p>
            <button type="button" class="bt-ghost-btn" data-launch-tool="doc-reader">Open Document Reader</button>
          </div>

          <div class="bt-tool-card">
            <div class="bt-card-head">
              <h3>Batch Format Converter</h3>
              <span class="bt-card-meta">Multi-File Bulk Translation</span>
            </div>
            <p class="bt-card-desc">Drop any collection of images and office documents, choose target formats, and batch convert everything into a single downloaded ZIP archive.</p>
            <button type="button" class="bt-ghost-btn" data-launch-tool="converter">Open Batch Converter</button>
          </div>
        </div>
      </div>
    `;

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
            <button type="button" class="bt-primary-btn" id="btImgDownloadBtn">Download ${stripFileExtension(active.name)}.${targetExt}</button>
            <div class="bt-btn-row">
              <button type="button" class="bt-ghost-btn" id="btImgCopyB64Btn">Copy Base64</button>
              <button type="button" class="bt-ghost-btn" id="btImgSendPdfBtn">Send to PDF</button>
              ${this.imageQueue.length > 1 ? '<button type="button" class="bt-ghost-btn" id="btImgBatchZipBtn">Batch ZIP</button>' : ''}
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
      const out = await this.encodeImageItemOutput(item, this.imgWidth, this.imgHeight);
      const outName = `${stripFileExtension(item.name)}.${out.ext}`;
      this.triggerDownload(outName, out.bytes, out.mime);
      this.setStatus(
        `Exported ${outName} (${computeSavingsLabel(item.bytes.byteLength, out.bytes.byteLength)})`,
        'ok',
      );
    } catch (err) {
      this.setStatus(
        `Image export failed: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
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
        this.setStatus('Clipboard API unavailable in this context.', 'error');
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
      this.setStatus(`Converting ${this.imageQueue.length} images...`, 'neutral');
      const entries: Array<{ path: string; data: Uint8Array }> = [];
      for (const item of this.imageQueue) {
        const w = item.id === this.activeImageId ? this.imgWidth : item.naturalWidth;
        const h = item.id === this.activeImageId ? this.imgHeight : item.naturalHeight;
        const out = await this.encodeImageItemOutput(item, w, h);
        entries.push({
          path: `${stripFileExtension(item.name)}.${out.ext}`,
          data: out.bytes,
        });
      }
      const zipBytes = await buildZipBytes(entries, 6);
      this.triggerDownload('converted-images.zip', zipBytes, 'application/zip');
      this.setStatus(
        `Exported ${entries.length} converted images in converted-images.zip (${formatFileSize(zipBytes.byteLength)}).`,
        'ok',
      );
    } catch (err) {
      this.setStatus(
        `Batch ZIP export failed: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    }
  }

  // ==================== 3. ZIP ARCHIVE STUDIO ====================

  private async loadZipArchiveBytes(name: string, bytes: Uint8Array): Promise<void> {
    try {
      const inspected = await inspectZipBytes(bytes);
      const zip = await JSZip.loadAsync(bytes);
      const fullEntries: ZipEditableEntry[] = [];
      for (const meta of inspected.entries) {
        const fileObj = zip.file(meta.path);
        const rawBytes = !meta.dir && fileObj ? await fileObj.async('uint8array') : new Uint8Array(0);
        fullEntries.push({ ...meta, bytes: rawBytes });
      }
      this.zipArchiveName = name.endsWith('.zip') ? name : `${name}.zip`;
      this.zipEntries = fullEntries;
      this.zipSearchQuery = '';
      this.zipRenamingPath = null;
      this.zipSelectedPaths.clear();
      this.activeTool = 'zip';
      this.callbacks.onToolRouteChange?.('zip');
      this.setStatus(
        `Opened ${this.zipArchiveName} (${fullEntries.filter((e) => !e.dir).length} files · ${formatFileSize(inspected.totalUncompressed)})`,
        'ok',
      );
      this.render();
    } catch (err) {
      this.setStatus(
        `Could not read ZIP archive "${name}": ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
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
            <button type="button" class="bt-ghost-btn" id="btZipOpenBtn">Open .zip</button>
            <button type="button" class="bt-ghost-btn" id="btZipAddFilesBtn">+ Add Files</button>
            <button type="button" class="bt-ghost-btn" id="btZipNewFolderBtn">+ Folder</button>
            <button type="button" class="bt-ghost-btn" id="btZipExtractSelBtn" ${this.zipSelectedPaths.size === 0 ? 'disabled' : ''}>Extract Selected (${this.zipSelectedPaths.size})</button>
            <button type="button" class="bt-primary-btn" id="btZipBuildBtn" ${this.zipEntries.length === 0 ? 'disabled' : ''}>Download .zip</button>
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
        this.triggerDownload(entry.name, entry.bytes, 'application/octet-stream');
        this.setStatus(`Extracted ${entry.name} (${formatFileSize(entry.bytes.byteLength)}).`, 'ok');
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
      if (selectedEntries.length === 1) {
        const item = selectedEntries[0];
        this.triggerDownload(item.name, item.bytes, 'application/octet-stream');
        this.setStatus(`Extracted ${item.name} (${formatFileSize(item.bytes.byteLength)}).`, 'ok');
        return;
      }
      const archiveBase = stripFileExtension(this.zipArchiveName);
      const outZipBytes = await buildZipBytes(
        selectedEntries.map((e) => ({ path: e.path, data: e.bytes })),
        6,
      );
      this.triggerDownload(`${archiveBase}-extracted.zip`, outZipBytes, 'application/zip');
      this.setStatus(`Batch extracted ${selectedEntries.length} items into ${archiveBase}-extracted.zip.`, 'ok');
    } catch (err) {
      this.setStatus(`Batch extraction failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }

  private async downloadBuiltZip(): Promise<void> {
    try {
      const outBytes = await buildZipBytes(
        this.zipEntries.map((e) => ({ path: e.path, data: e.bytes, dir: e.dir })),
        this.zipCompression,
      );
      this.triggerDownload(this.zipArchiveName, outBytes, 'application/zip');
      const rawTotal = this.zipEntries.reduce((s, e) => s + e.uncompressedSize, 0);
      this.setStatus(
        `Built ${this.zipArchiveName} (${computeSavingsLabel(rawTotal, outBytes.byteLength)})`,
        'ok',
      );
    } catch (err) {
      this.setStatus(
        `Failed to build ZIP: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    }
  }

  // ==================== 4. PDF TOOLKIT ====================

  private async addFilesToPdfMerge(files: File[]): Promise<void> {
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
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      this.pdfSingleItem = {
        id: `pdfs-${Date.now().toString(36)}`,
        name,
        bytes,
        pageCount: doc.getPageCount(),
      };
      this.pdfPageRangeSpec = doc.getPageCount() > 1 ? `1-${Math.min(3, doc.getPageCount())}` : '1';
      this.pdfMetaTitle = doc.getTitle() ?? '';
      this.pdfMetaAuthor = doc.getAuthor() ?? '';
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

  private renderPdfToolkitStage(): void {
    const subTabs: Array<{ id: PdfToolMode; label: string }> = [
      { id: 'merge', label: 'Merge PDFs' },
      { id: 'split', label: 'Split / Extract' },
      { id: 'rotate', label: 'Rotate Pages' },
      { id: 'img2pdf', label: 'Images -> PDF' },
      { id: 'pdf2img', label: 'PDF -> Images' },
      { id: 'watermark', label: 'Watermark & Meta' },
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
      } else if (this.pdfToolMode === 'pdf2img') {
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
      } else {
        opHtml = `
          <div class="bt-panel-block">
            <div class="bt-field-grid">
              <label class="bt-field">
                <span>Diagonal Watermark Text (optional)</span>
                <input type="text" id="btPdfWmTextInp" class="bt-input" value="${this.escapeHtml(this.pdfWatermarkText)}" placeholder="e.g. DRAFT or CONFIDENTIAL" />
              </label>
              <label class="bt-field">
                <span>Opacity (${Math.round(this.pdfWatermarkOpacity * 100)}%)</span>
                <input type="range" id="btPdfWmOpacity" min="5" max="80" value="${Math.round(this.pdfWatermarkOpacity * 100)}" />
              </label>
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
              <span>Strip existing document metadata &amp; re-compress object streams</span>
            </label>
            <div class="bt-btn-row">
              <button type="button" class="bt-primary-btn" id="btPdfRunWatermarkBtn" ${!single || this.pdfToolBusy ? 'disabled' : ''}>Apply &amp; Download PDF</button>
            </div>
          </div>
        `;
      }

      bodyHtml = singleBanner + opHtml;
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
        this.pdfToolMode = btn.dataset.pdfMode as PdfToolMode;
        this.render();
      });
    });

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
        try {
          this.pdfToolBusy = true;
          this.render();
          const out = await mergePdfBytes(this.pdfMergeQueue.map((p) => p.bytes));
          this.triggerDownload('merged-document.pdf', out, 'application/pdf');
          this.setStatus(`Merged ${this.pdfMergeQueue.length} PDFs (${formatFileSize(out.byteLength)}).`, 'ok');
        } catch (err) {
          this.setStatus(`Merge failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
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
        try {
          this.pdfToolBusy = true;
          this.render();
          const prepared: Array<{ bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' }> = [];
          for (const img of this.pdfImgToPdfQueue) {
            if (img.mimeType === 'image/png' || img.mimeType === 'image/jpeg') {
              prepared.push({ bytes: img.bytes, mimeType: img.mimeType });
            } else {
              const canvas = await this.renderImageToCanvas(img, img.naturalWidth, img.naturalHeight);
              const pngBytes = await this.canvasToBytes(canvas, 'image/png', 1);
              prepared.push({ bytes: pngBytes, mimeType: 'image/png' });
            }
          }
          const out = await imagesToPdfBytes(prepared, {
            pageSize: this.pdfImgPageSize,
            marginPt: this.pdfImgMarginPt,
          });
          this.triggerDownload('images-compiled.pdf', out, 'application/pdf');
          this.setStatus(`Created PDF from ${prepared.length} image(s) (${formatFileSize(out.byteLength)}).`, 'ok');
        } catch (err) {
          this.setStatus(`PDF creation failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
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
      void (async () => {
        try {
          this.pdfToolBusy = true;
          this.render();
          const out = await splitPdfBytes(this.pdfSingleItem!.bytes, pages);
          const outName = `${stripFileExtension(this.pdfSingleItem!.name)}-pages.pdf`;
          this.triggerDownload(outName, out, 'application/pdf');
          this.setStatus(`Extracted ${pages.length} page(s) to ${outName} (${formatFileSize(out.byteLength)}).`, 'ok');
        } catch (err) {
          this.setStatus(`Extract failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
        } finally {
          this.pdfToolBusy = false;
          this.render();
        }
      })();
    });

    this.stageEl.querySelector('#btPdfSplitAllZipBtn')?.addEventListener('click', () => {
      if (!this.pdfSingleItem) return;
      void (async () => {
        try {
          this.pdfToolBusy = true;
          this.render();
          const parts = await splitPdfEveryPageBytes(this.pdfSingleItem!.bytes);
          const base = stripFileExtension(this.pdfSingleItem!.name);
          const zipBytes = await buildZipBytes(
            parts.map((p) => ({
              path: `${base}-page-${String(p.pageNumber).padStart(3, '0')}.pdf`,
              data: p.bytes,
            })),
            6,
          );
          this.triggerDownload(`${base}-split-pages.zip`, zipBytes, 'application/zip');
          this.setStatus(`Split ${parts.length} pages into ${base}-split-pages.zip.`, 'ok');
        } catch (err) {
          this.setStatus(`Split failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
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
      const spec = this.stageEl.querySelector<HTMLInputElement>('#btPdfRotRangeInp')?.value.trim() ?? '';
      this.pdfPageRangeSpec = spec;
      const pages = spec ? parsePageRanges(spec, this.pdfSingleItem.pageCount) : undefined;
      void (async () => {
        try {
          this.pdfToolBusy = true;
          this.render();
          const out = await rotatePdfBytes(this.pdfSingleItem!.bytes, this.pdfRotateDeg, pages);
          const outName = `${stripFileExtension(this.pdfSingleItem!.name)}-rotated.pdf`;
          this.triggerDownload(outName, out, 'application/pdf');
          this.setStatus(`Rotated PDF by ${this.pdfRotateDeg}° -> ${outName}.`, 'ok');
        } catch (err) {
          this.setStatus(`Rotate failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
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

    const wmTextInp = this.stageEl.querySelector<HTMLInputElement>('#btPdfWmTextInp');
    wmTextInp?.addEventListener('input', () => {
      this.pdfWatermarkText = wmTextInp.value;
    });
    const wmOpRange = this.stageEl.querySelector<HTMLInputElement>('#btPdfWmOpacity');
    wmOpRange?.addEventListener('input', () => {
      this.pdfWatermarkOpacity = Number(wmOpRange.value) / 100;
      const lbl = wmOpRange.previousElementSibling;
      if (lbl) lbl.textContent = `Opacity (${wmOpRange.value}%)`;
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
    this.stageEl.querySelector('#btPdfRunWatermarkBtn')?.addEventListener('click', () => {
      if (!this.pdfSingleItem) return;
      void (async () => {
        try {
          this.pdfToolBusy = true;
          this.render();
          const out = await watermarkAndCompressPdfBytes(this.pdfSingleItem!.bytes, {
            watermarkText: this.pdfWatermarkText,
            opacity: this.pdfWatermarkOpacity,
            fontSize: this.pdfWatermarkSize,
            title: this.pdfMetaTitle,
            author: this.pdfMetaAuthor,
            stripMetadata: this.pdfStripMeta,
          });
          const outName = `${stripFileExtension(this.pdfSingleItem!.name)}-updated.pdf`;
          this.triggerDownload(outName, out, 'application/pdf');
          this.setStatus(
            `Processed ${outName} (${computeSavingsLabel(this.pdfSingleItem!.bytes.byteLength, out.byteLength)})`,
            'ok',
          );
        } catch (err) {
          this.setStatus(`Process failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
        } finally {
          this.pdfToolBusy = false;
          this.render();
        }
      })();
    });
  }

  private async exportPdfPagesAsImages(item: PdfQueueItem, rangeSpec: string): Promise<void> {
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let doc: pdfjsLib.PDFDocumentProxy | null = null;
    try {
      this.pdfToolBusy = true;
      this.render();
      loadingTask = pdfjsLib.getDocument({ data: item.bytes.slice() });
      doc = await loadingTask.promise;
      const pages = rangeSpec ? parsePageRanges(rangeSpec, doc.numPages) : Array.from({ length: doc.numPages }, (_, i) => i + 1);
      if (pages.length === 0) throw new Error('No valid pages matched the specified range.');

      const ext = this.pdfToImgFormat === 'image/png' ? 'png' : 'jpg';
      const base = stripFileExtension(item.name);
      const renderedEntries: Array<{ path: string; data: Uint8Array }> = [];

      for (const pageNum of pages) {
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
      }

      if (renderedEntries.length === 1) {
        this.triggerDownload(renderedEntries[0].path, renderedEntries[0].data, this.pdfToImgFormat);
        this.setStatus(`Exported ${renderedEntries[0].path} (${formatFileSize(renderedEntries[0].data.byteLength)}).`, 'ok');
      } else {
        const zipBytes = await buildZipBytes(renderedEntries, 6);
        this.triggerDownload(`${base}-images.zip`, zipBytes, 'application/zip');
        this.setStatus(`Rendered ${renderedEntries.length} pages into ${base}-images.zip.`, 'ok');
      }
    } catch (err) {
      this.setStatus(`PDF render failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      if (doc) await doc.cleanup();
      if (loadingTask) await loadingTask.destroy();
      this.pdfToolBusy = false;
      this.render();
    }
  }

  // ==================== 5. PDF READER ====================

  private async loadPdfIntoReader(name: string, bytes: Uint8Array): Promise<void> {
    try {
      if (this.readerPdfDoc) {
        await this.readerPdfDoc.cleanup();
        this.readerPdfDoc = null;
      }
      if (this.readerPdfTask) {
        await this.readerPdfTask.destroy();
        this.readerPdfTask = null;
      }
      const task = pdfjsLib.getDocument({ data: bytes.slice() });
      this.readerPdfTask = task;
      const doc = await task.promise;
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

      this.activeTool = 'pdf-reader';
      this.callbacks.onToolRouteChange?.('pdf-reader');
      this.setStatus(`Opened ${name} (${doc.numPages} pages).`, 'ok');
      this.render();
    } catch (err) {
      this.setStatus(
        `Unable to open PDF "${name}": ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
      this.render();
    }
  }

  private renderPdfReaderStage(): void {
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

    this.stageEl.innerHTML = `
      <div class="bt-reader-shell is-theme-${this.readerTheme}">
        <div class="bt-reader-toolbar">
          <div class="bt-row-btns">
            <button type="button" class="bt-mini-btn ${this.readerShowThumbs ? 'is-active' : ''}" id="btReaderThumbToggle">Thumbs</button>
            <button type="button" class="bt-mini-btn" id="btReaderPrevBtn" ${this.readerPageNum <= 1 ? 'disabled' : ''}>Prev</button>
            <form class="bt-page-jump" id="btReaderJumpForm">
              <input type="number" id="btReaderPageInp" class="bt-input bt-input-xs bt-tabular" min="1" max="${this.readerTotalPages}" value="${this.readerPageNum}" />
              <span class="bt-tabular">/ ${this.readerTotalPages}</span>
            </form>
            <button type="button" class="bt-mini-btn" id="btReaderNextBtn" ${this.readerPageNum >= this.readerTotalPages ? 'disabled' : ''}>Next</button>
          </div>

          <div class="bt-row-btns">
            <select id="btReaderZoomSel" class="bt-input bt-input-sm">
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

          <form class="bt-row-btns" id="btReaderSearchForm">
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

          <div class="bt-row-btns">
            <button type="button" class="bt-mini-btn" id="btReaderCopyTxtBtn">Copy Page Text</button>
            <button type="button" class="bt-mini-btn" id="btReaderExportTxtBtn">Export .txt</button>
            <button type="button" class="bt-mini-btn" id="btReaderToToolkitBtn">PDF Toolkit</button>
          </div>
        </div>

        <div class="bt-reader-body">
          ${
            this.readerShowThumbs
              ? `<aside class="bt-reader-thumbs" id="btReaderThumbsList">
                  ${Array.from({ length: Math.min(this.readerTotalPages, 60) }, (_, i) => i + 1)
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
        </div>
      </div>
    `;

    this.bindPdfReaderEvents();
    void this.renderCurrentPdfPage();
    if (this.readerShowThumbs) {
      void this.renderPdfThumbnails();
    }
  }

  private bindPdfReaderEvents(): void {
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
  }

  private async renderCurrentPdfPage(): Promise<void> {
    if (!this.readerPdfDoc) return;
    const seq = ++this.readerRenderSeq;
    const canvas = this.stageEl.querySelector<HTMLCanvasElement>('#btReaderCanvas');
    const viewportEl = this.stageEl.querySelector<HTMLElement>('#btReaderViewport');
    if (!canvas || !viewportEl) return;

    try {
      const page = await this.readerPdfDoc.getPage(this.readerPageNum);
      if (seq !== this.readerRenderSeq || this.destroyed) return;

      const baseVp = page.getViewport({ scale: 1, rotation: this.readerRotation });
      let scale = typeof this.readerZoom === 'number' ? this.readerZoom : 1;
      if (this.readerZoom === 'fit') {
        const availW = Math.max(320, viewportEl.clientWidth - 44);
        scale = Math.max(0.45, Math.min(2.4, availW / baseVp.width));
      }

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const vp = page.getViewport({ scale, rotation: this.readerRotation });
      canvas.width = Math.max(1, Math.floor(vp.width * dpr));
      canvas.height = Math.max(1, Math.floor(vp.height * dpr));
      canvas.style.width = `${Math.floor(vp.width)}px`;
      canvas.style.height = `${Math.floor(vp.height)}px`;

      const ctx = canvas.getContext('2d')!;
      await page.render({
        canvas,
        canvasContext: ctx,
        viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      }).promise;
    } catch {
      // ignore cancelled/transient render
    }
  }

  private async renderPdfThumbnails(): Promise<void> {
    if (!this.readerPdfDoc) return;
    const canvases = this.stageEl.querySelectorAll<HTMLCanvasElement>('[data-thumb-canvas]');
    for (const c of canvases) {
      if (this.destroyed || this.activeTool !== 'pdf-reader') return;
      const p = Number(c.dataset.thumbCanvas);
      if (!p) continue;
      try {
        const page = await this.readerPdfDoc.getPage(p);
        const vp = page.getViewport({ scale: 0.22 });
        c.width = Math.max(1, Math.floor(vp.width));
        c.height = Math.max(1, Math.floor(vp.height));
        const ctx = c.getContext('2d')!;
        await page.render({ canvas: c, canvasContext: ctx, viewport: vp }).promise;
      } catch {
        // skip thumbnail error
      }
    }
  }

  private async extractPageTextCached(pageNum: number): Promise<string> {
    if (!this.readerPdfDoc) return '';
    const cached = this.readerPageTexts.get(pageNum);
    if (cached !== undefined) return cached;
    const page = await this.readerPdfDoc.getPage(pageNum);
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
    this.readerPageTexts.set(pageNum, text);
    return text;
  }

  private async searchPdfText(query: string): Promise<void> {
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
      const txt = (await this.extractPageTextCached(p)).toLowerCase();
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
    try {
      const chunks: string[] = [];
      for (let p = 1; p <= this.readerTotalPages; p++) {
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
        const sheets = parseSpreadsheetBytes(bytes);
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
          <h3>Document Reader &amp; Format Converter</h3>
          <p>Drop DOCX, ODT, XLSX, XLS, ODS, CSV, TSV, Markdown, RTF, HTML, JSON, XML, or TXT files to inspect cleanly and convert to PDF, HTML, TXT, CSV, or XLSX.</p>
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
      <div class="bt-doc-shell">
        <div class="bt-toolbar-card">
          <div class="bt-toolbar-left">
            ${
              doc.kind === 'prose'
                ? `<button type="button" class="bt-mini-btn ${!doc.showSource ? 'is-active' : ''}" id="btDocFormattedBtn">Formatted</button>
                   <button type="button" class="bt-mini-btn ${doc.showSource ? 'is-active' : ''}" id="btDocSourceBtn">Source Text</button>`
                : ''
            }
          </div>
          <div class="bt-toolbar-right">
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
  }

  private bindDocReaderEvents(doc: LoadedDocumentState): void {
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
          const pdfBytes = await exportTextToPdfBytes(doc.name, doc.plainText, {
            monospace: doc.kind !== 'prose',
          });
          const outName = `${stripFileExtension(doc.name)}.pdf`;
          this.triggerDownload(outName, pdfBytes, 'application/pdf');
          this.setStatus(`Converted ${doc.name} -> ${outName} (${formatFileSize(pdfBytes.byteLength)}).`, 'ok');
        } catch (err) {
          this.setStatus(`PDF export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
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
      this.triggerDownload(outName, new TextEncoder().encode(fullHtml), 'text/html;charset=utf-8');
      this.setStatus(`Exported ${outName}.`, 'ok');
    });

    this.stageEl.querySelector('#btDocExportTxtBtn')?.addEventListener('click', () => {
      const outName = `${stripFileExtension(doc.name)}.txt`;
      this.triggerDownload(outName, new TextEncoder().encode(doc.plainText), 'text/plain;charset=utf-8');
      this.setStatus(`Exported ${outName}.`, 'ok');
    });

    this.stageEl.querySelector('#btDocExportCsvBtn')?.addEventListener('click', () => {
      const activeSheet = doc.sheets[doc.activeSheetIdx] ?? doc.sheets[0];
      if (!activeSheet) return;
      const csv = spreadsheetRowsToCsv(activeSheet.rows);
      const outName = `${stripFileExtension(doc.name)}-${activeSheet.name}.csv`;
      this.triggerDownload(outName, new TextEncoder().encode(csv), 'text/csv;charset=utf-8');
      this.setStatus(`Exported ${outName}.`, 'ok');
    });

    this.stageEl.querySelector('#btDocExportXlsxBtn')?.addEventListener('click', () => {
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
    this.stageEl.innerHTML = `
      <div class="bt-zip-layout">
        <div class="bt-toolbar-card">
          <div class="bt-toolbar-left">
            <label class="bt-inline-field">
              <span>Target Image Format</span>
              <select id="btConvImgSel" class="bt-input bt-input-sm">
                <option value="webp" ${this.converterTargetImage === 'webp' ? 'selected' : ''}>WebP (.webp)</option>
                <option value="png" ${this.converterTargetImage === 'png' ? 'selected' : ''}>PNG (.png)</option>
                <option value="jpeg" ${this.converterTargetImage === 'jpeg' ? 'selected' : ''}>JPEG (.jpg)</option>
              </select>
            </label>
            <label class="bt-inline-field">
              <span>Target Document Format</span>
              <select id="btConvDocSel" class="bt-input bt-input-sm">
                <option value="pdf" ${this.converterTargetDoc === 'pdf' ? 'selected' : ''}>PDF (.pdf)</option>
                <option value="html" ${this.converterTargetDoc === 'html' ? 'selected' : ''}>HTML (.html)</option>
                <option value="txt" ${this.converterTargetDoc === 'txt' ? 'selected' : ''}>Plain Text (.txt)</option>
                <option value="md" ${this.converterTargetDoc === 'md' ? 'selected' : ''}>Markdown (.md)</option>
              </select>
            </label>
          </div>
          <div class="bt-toolbar-right">
            <button type="button" class="bt-ghost-btn" id="btConvAddFilesBtn">+ Add Files</button>
            <button type="button" class="bt-ghost-btn" id="btConvClearBtn" ${this.converterQueue.length === 0 ? 'disabled' : ''}>Clear Queue</button>
            <button type="button" class="bt-primary-btn" id="btConvRunBtn" ${this.converterQueue.length === 0 || this.converterBusy ? 'disabled' : ''}>Batch Convert &amp; Download ZIP</button>
          </div>
        </div>

        <div class="bt-table-meta">
          <span class="bt-tabular">${this.converterQueue.length} items queued for bulk conversion</span>
        </div>

        ${
          this.converterQueue.length === 0
            ? `
            <div class="bt-empty-panel">
              <h3>Multi-File Batch Format Converter</h3>
              <p>Drop any mix of images, PDFs, word documents, spreadsheets, or text files here to bulk translate and bundle them into a single converted .zip archive.</p>
              <button type="button" class="bt-primary-btn" id="btConvPickBtn">Select Files to Convert</button>
            </div>
          `
            : `
            <div class="bt-table-wrap">
              <table class="bt-table">
                <thead>
                  <tr>
                    <th>Filename</th>
                    <th>Type Detected</th>
                    <th>Original Size</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  ${this.converterQueue
                    .map(
                      (item, idx) => `
                    <tr>
                      <td class="bt-td-path"><strong>${this.escapeHtml(item.name)}</strong></td>
                      <td><span class="bt-card-meta">${item.tool.toUpperCase()}</span></td>
                      <td class="bt-tabular">${formatFileSize(item.bytes.byteLength)}</td>
                      <td>
                        <button type="button" class="bt-icon-del" data-conv-del="${idx}" aria-label="Remove item">×</button>
                      </td>
                    </tr>
                  `,
                    )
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

  private bindBatchConverterEvents(): void {
    const imgSel = this.stageEl.querySelector<HTMLSelectElement>('#btConvImgSel');
    imgSel?.addEventListener('change', () => {
      this.converterTargetImage = imgSel.value as 'webp' | 'png' | 'jpeg';
    });
    const docSel = this.stageEl.querySelector<HTMLSelectElement>('#btConvDocSel');
    docSel?.addEventListener('change', () => {
      this.converterTargetDoc = docSel.value as 'pdf' | 'html' | 'txt' | 'md';
    });

    this.stageEl.querySelector('#btConvAddFilesBtn')?.addEventListener('click', () => {
      this.pickTempFiles('', true, (files) => void this.addFilesToConverterQueue(files));
    });
    this.stageEl.querySelector('#btConvPickBtn')?.addEventListener('click', () => {
      this.pickTempFiles('', true, (files) => void this.addFilesToConverterQueue(files));
    });
    this.stageEl.querySelector('#btConvClearBtn')?.addEventListener('click', () => {
      this.converterQueue = [];
      this.render();
    });

    this.stageEl.querySelectorAll<HTMLButtonElement>('[data-conv-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.convDel);
        this.converterQueue.splice(idx, 1);
        this.render();
      });
    });

    this.stageEl.querySelector('#btConvRunBtn')?.addEventListener('click', () => {
      void this.runBatchConversion();
    });
  }

  private async runBatchConversion(): Promise<void> {
    try {
      this.converterBusy = true;
      this.render();
      this.setStatus(`Converting ${this.converterQueue.length} files...`, 'neutral');

      const convertedEntries: Array<{ path: string; data: Uint8Array }> = [];
      for (const item of this.converterQueue) {
        const base = stripFileExtension(item.name);
        if (item.tool === 'image') {
          const imgItem = await this.createImageItemFromBytes(item.name, item.bytes, item.mime);
          this.imgFormat = `image/${this.converterTargetImage}` as ImageFormat;
          const out = await this.encodeImageItemOutput(imgItem, imgItem.naturalWidth, imgItem.naturalHeight);
          URL.revokeObjectURL(imgItem.bitmapUrl);
          convertedEntries.push({
            path: `converted-images/${base}.${out.ext}`,
            data: out.bytes,
          });
        } else if (item.tool === 'doc-reader' || item.tool === 'pdf-reader' || item.tool === 'pdf-tools') {
          const ext = getFileExtension(item.name);
          let textContent = '';
          try {
            if (ext === 'docx') {
              const ab = item.bytes.buffer.slice(item.bytes.byteOffset, item.bytes.byteOffset + item.bytes.byteLength) as ArrayBuffer;
              const r = await mammoth.extractRawText({ arrayBuffer: ab });
              textContent = r.value || '';
            } else if (ext === 'odt') {
              const odt = await extractOdtBytes(item.bytes);
              textContent = odt.text;
            } else if (['xlsx', 'xls', 'ods', 'csv', 'tsv'].includes(ext)) {
              const sheets = parseSpreadsheetBytes(item.bytes);
              textContent = sheets.map((s) => `Sheet: ${s.name}\n${s.csv}`).join('\n\n');
            } else {
              textContent = new TextDecoder('utf-8', { fatal: false }).decode(item.bytes);
            }
          } catch {
            textContent = `[Could not parse content of ${item.name}]`;
          }

          if (this.converterTargetDoc === 'pdf') {
            const pdfBytes = await exportTextToPdfBytes(base, textContent);
            convertedEntries.push({ path: `converted-docs/${base}.pdf`, data: pdfBytes });
          } else if (this.converterTargetDoc === 'html') {
            const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${this.escapeHtml(item.name)}</title></head><body><pre>${this.escapeHtml(textContent)}</pre></body></html>`;
            convertedEntries.push({ path: `converted-docs/${base}.html`, data: new TextEncoder().encode(html) });
          } else if (this.converterTargetDoc === 'md') {
            const md = `# ${base}\n\n${textContent}`;
            convertedEntries.push({ path: `converted-docs/${base}.md`, data: new TextEncoder().encode(md) });
          } else {
            convertedEntries.push({ path: `converted-docs/${base}.txt`, data: new TextEncoder().encode(textContent) });
          }
        } else {
          // Fallback pass-through
          convertedEntries.push({ path: `other/${item.name}`, data: item.bytes });
        }
      }

      const zipBytes = await buildZipBytes(convertedEntries, 6);
      this.triggerDownload('multi-converted.zip', zipBytes, 'application/zip');
      this.setStatus(`Successfully batch converted ${this.converterQueue.length} files into multi-converted.zip (${formatFileSize(zipBytes.byteLength)}).`, 'ok');
    } catch (err) {
      this.setStatus(`Batch conversion failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      this.converterBusy = false;
      this.render();
    }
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
    if (this.destroyed) return;
    this.destroyed = true;
    for (const item of this.imageQueue) {
      URL.revokeObjectURL(item.bitmapUrl);
    }
    this.imageQueue = [];
    if (this.readerPdfDoc) {
      void this.readerPdfDoc.cleanup();
      this.readerPdfDoc = null;
    }
    if (this.readerPdfTask) {
      void this.readerPdfTask.destroy();
      this.readerPdfTask = null;
    }
  }
}
