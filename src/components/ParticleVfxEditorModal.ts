import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  ElementalSpellBurstSystem,
  QiAuraParticleSystem,
  type ElementalBurstStyle,
} from '../avatarQiParticles';
import { createSoulHallDuelistRig, type ArenaDuelistRig } from '../arena/arenaModels';
import {
  createAscensionAvatar,
  createSerpentHead,
  createSerpentSegment,
  type AscensionAvatarRig,
  type ModelResources,
} from '../models';
import { createContactShadowTexture, createSnakeScaleTexture } from '../textures';
import {
  CURATED_VFX_PRESETS,
  VFX_COLOR_SWATCHES,
  applyVfxConfigToAuraParams,
  applyVfxConfigToBurstParams,
  applyVfxPresetById,
  cssHexToNumber,
  decodeVfxShareCode,
  deleteUserVfxPreset,
  encodeVfxShareCode,
  getActiveVfxConfig,
  hexNumberToCss,
  loadUserVfxPresets,
  patchActiveVfxConfig,
  resetActiveVfxConfig,
  saveUserVfxPreset,
  type ParticleVfxConfig,
} from '../vfxConfig';

export type VfxPreviewSubject = 'serpent' | 'human' | 'soul_hall';
export type VfxEditorTab = 'aura' | 'burst' | 'presets';

export interface ParticleVfxEditorModalOptions {
  mountTarget: HTMLElement;
  initialSubject?: VfxPreviewSubject;
  onClose?: () => void;
  onNotify?: (message: string) => void;
}

const BURST_STYLE_OPTIONS: ReadonlyArray<{ id: 'auto' | ElementalBurstStyle; label: string }> = [
  { id: 'auto', label: 'Auto (Realm)' },
  { id: 'jade_qi', label: 'Jade Qi' },
  { id: 'azure_thunder', label: 'Azure Thunder' },
  { id: 'flame_lotus', label: 'Flame Lotus' },
  { id: 'nether_soul', label: 'Nether Soul' },
  { id: 'frost_gale', label: 'Frost Gale' },
];

const QUICK_AUDITION_STYLES: ReadonlyArray<{ id: ElementalBurstStyle; label: string }> = [
  { id: 'jade_qi', label: 'Jade Qi' },
  { id: 'azure_thunder', label: 'Thunder' },
  { id: 'flame_lotus', label: 'Flame Lotus' },
  { id: 'nether_soul', label: 'Nether Soul' },
  { id: 'frost_gale', label: 'Frost Gale' },
];

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface PreviewStageHandle {
  triggerBurst: (styleOverride?: ElementalBurstStyle, worldX?: number, worldZ?: number) => void;
  setSubject: (subject: VfxPreviewSubject) => void;
  resetCamera: () => void;
  resize: () => void;
  dispose: () => void;
}

/**
 * Interactive Visual Particle Effect Studio for customizing Qi aura glows
 * and elemental spell burst animations with a live 3D WebGL preview stage.
 */
export class ParticleVfxEditorModal {
  private readonly backdrop: HTMLDivElement;
  private readonly onClose?: () => void;
  private readonly onNotify?: (message: string) => void;
  private readonly canvasMount: HTMLElement;
  private readonly studioBodyEl: HTMLElement;
  private readonly statusNoteEl: HTMLElement;
  private readonly shareCodeInput: HTMLInputElement;
  private readonly onWindowKeyDown: (e: KeyboardEvent) => void;

  private isOpenFlag = false;
  private destroyed = false;
  private activeTab: VfxEditorTab = 'aura';
  private subject: VfxPreviewSubject;
  private auditionStyle: ElementalBurstStyle = 'flame_lotus';
  private directionalCone = false;
  private sprintMotion = false;
  private autoPulse = false;
  private simSpeed = 1.0;
  private previewStage: PreviewStageHandle | null = null;
  private statusTimer: number | null = null;

  constructor(options: ParticleVfxEditorModalOptions) {
    this.onClose = options.onClose;
    this.onNotify = options.onNotify;
    this.subject = options.initialSubject ?? 'serpent';

    this.backdrop = document.createElement('div');
    this.backdrop.className = 'modal-backdrop hidden vfx-editor-backdrop';
    this.backdrop.setAttribute('role', 'dialog');
    this.backdrop.setAttribute('aria-modal', 'true');
    this.backdrop.setAttribute('aria-labelledby', 'vfxStudioTitle');

    this.backdrop.innerHTML = `
      <div class="modal-card vfx-studio-card">
        <header class="vfx-studio-header">
          <div class="vfx-studio-heading">
            <p class="vfx-studio-kicker">Serpent Peaks · Live Shader Workshop</p>
            <h2 class="vfx-studio-title" id="vfxStudioTitle">Qi Aura &amp; Elemental VFX Studio</h2>
          </div>
          <div class="vfx-studio-header-actions">
            <span class="vfx-status-note" id="vfxStatusNote">Changes sync live to 3D World &amp; 1v1 Arena</span>
            <button type="button" class="ghost-btn compact" id="vfxResetDefaultBtn">Reset Default</button>
            <button type="button" class="primary-cta compact" id="vfxCloseBtn">Done</button>
          </div>
        </header>

        <div class="vfx-studio-layout">
          <!-- LEFT: INTERACTIVE 3D PREVIEW STAGE -->
          <section class="vfx-viewport-pane" aria-label="Interactive 3D particle preview stage">
            <div class="vfx-canvas-mount" id="vfxCanvasMount"></div>

            <div class="vfx-viewport-top-bar">
              <div class="vfx-segmented" role="group" aria-label="Preview avatar form">
                <button type="button" class="vfx-seg-btn ${this.subject === 'serpent' ? 'is-active' : ''}" data-vfx-subject="serpent">Serpent</button>
                <button type="button" class="vfx-seg-btn ${this.subject === 'human' ? 'is-active' : ''}" data-vfx-subject="human">Ascended Human</button>
                <button type="button" class="vfx-seg-btn ${this.subject === 'soul_hall' ? 'is-active' : ''}" data-vfx-subject="soul_hall">Hall of Soul</button>
              </div>
              <div class="vfx-viewport-hint">Drag to orbit · Scroll to zoom · Click dais or press Space to burst</div>
            </div>

            <div class="vfx-viewport-dock">
              <div class="vfx-dock-row">
                <button type="button" class="vfx-dock-cta" id="vfxTriggerBurstBtn">Cast Burst</button>
                <button type="button" class="vfx-dock-btn" id="vfxAutoPulseBtn" aria-pressed="false">Auto Pulse: Off</button>
                <button type="button" class="vfx-dock-btn" id="vfxMotionBtn" aria-pressed="false">Motion: Idle</button>
                <button type="button" class="vfx-dock-btn" id="vfxConeBtn" aria-pressed="false">Shape: Radial</button>
                <button type="button" class="vfx-dock-btn" id="vfxSpeedBtn">Speed: 1.0x</button>
                <button type="button" class="vfx-dock-btn" id="vfxResetCamBtn">Reset Cam</button>
              </div>
              <div class="vfx-dock-row vfx-audition-row" role="group" aria-label="Preview burst element">
                <span class="vfx-dock-label">Preview Burst:</span>
                ${QUICK_AUDITION_STYLES.map(
                  (st) => `
                    <button
                      type="button"
                      class="vfx-audition-btn ${this.auditionStyle === st.id ? 'is-active' : ''}"
                      data-vfx-audition="${st.id}"
                    >${escapeHtml(st.label)}</button>
                  `,
                ).join('')}
              </div>
            </div>
          </section>

          <!-- RIGHT: TABBED PARAMETER INSPECTOR -->
          <aside class="vfx-inspector-pane" aria-label="Particle effect parameters">
            <div class="vfx-tabs" role="tablist" aria-label="VFX editor sections">
              <button type="button" class="vfx-tab-btn is-active" data-vfx-tab="aura" role="tab" aria-selected="true">Qi Aura</button>
              <button type="button" class="vfx-tab-btn" data-vfx-tab="burst" role="tab" aria-selected="false">Spell Bursts</button>
              <button type="button" class="vfx-tab-btn" data-vfx-tab="presets" role="tab" aria-selected="false">Presets &amp; Share</button>
            </div>

            <div class="vfx-inspector-body" id="vfxInspectorBody"></div>

            <div class="vfx-share-footer">
              <label class="vfx-share-label" for="vfxShareCodeInput">Share Code (VFX1)</label>
              <div class="vfx-share-row">
                <input
                  type="text"
                  id="vfxShareCodeInput"
                  class="vfx-share-input"
                  spellcheck="false"
                  autocomplete="off"
                  aria-label="VFX share code"
                />
                <button type="button" class="vfx-mini-btn" id="vfxCopyCodeBtn">Copy</button>
                <button type="button" class="vfx-mini-btn is-accent" id="vfxImportCodeBtn">Import</button>
              </div>
            </div>
          </aside>
        </div>
      </div>
    `;

    options.mountTarget.appendChild(this.backdrop);

    this.canvasMount = this.backdrop.querySelector('#vfxCanvasMount')!;
    this.studioBodyEl = this.backdrop.querySelector('#vfxInspectorBody')!;
    this.statusNoteEl = this.backdrop.querySelector('#vfxStatusNote')!;
    this.shareCodeInput = this.backdrop.querySelector('#vfxShareCodeInput')!;

    this.bindStaticEvents();

    this.onWindowKeyDown = (e: KeyboardEvent) => {
      if (!this.isOpenFlag || this.destroyed) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        if (e.key === 'Escape') {
          (document.activeElement as HTMLElement).blur();
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
        return;
      }
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        e.stopPropagation();
        this.triggerPreviewBurst();
      }
    };
    window.addEventListener('keydown', this.onWindowKeyDown, true);
  }

  public isOpen(): boolean {
    return this.isOpenFlag && !this.destroyed;
  }

  public open(initialSubject?: VfxPreviewSubject): void {
    if (this.destroyed) return;
    if (initialSubject) {
      this.subject = initialSubject;
      this.syncSubjectButtons();
    }
    this.isOpenFlag = true;
    this.backdrop.classList.remove('hidden');
    this.renderInspector();
    this.syncShareCodeInput();

    if (!this.previewStage) {
      this.previewStage = this.mountPreviewStage();
    } else {
      this.previewStage.setSubject(this.subject);
      this.previewStage.resize();
    }
  }

  public close(): void {
    if (!this.isOpenFlag) return;
    this.isOpenFlag = false;
    this.backdrop.classList.add('hidden');
    if (this.previewStage) {
      this.previewStage.dispose();
      this.previewStage = null;
    }
    this.onClose?.();
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.isOpenFlag = false;
    if (this.statusTimer !== null) {
      clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }
    window.removeEventListener('keydown', this.onWindowKeyDown, true);
    if (this.previewStage) {
      this.previewStage.dispose();
      this.previewStage = null;
    }
    this.backdrop.remove();
  }

  private showStatus(msg: string): void {
    this.statusNoteEl.textContent = msg;
    this.onNotify?.(msg);
    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
    this.statusTimer = window.setTimeout(() => {
      if (!this.destroyed) {
        this.statusNoteEl.textContent = 'Changes sync live to 3D World & 1v1 Arena';
      }
    }, 2600);
  }

  private syncShareCodeInput(): void {
    this.shareCodeInput.value = encodeVfxShareCode(getActiveVfxConfig());
  }

  private syncSubjectButtons(): void {
    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-vfx-subject]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.vfxSubject === this.subject);
    });
  }

  private triggerPreviewBurst(styleOverride?: ElementalBurstStyle): void {
    const cfg = getActiveVfxConfig();
    const chosen =
      styleOverride ??
      (cfg.burst.styleOverride !== 'auto' ? cfg.burst.styleOverride : this.auditionStyle);
    this.previewStage?.triggerBurst(chosen);
  }

  private bindStaticEvents(): void {
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) {
        this.close();
      }
    });

    this.backdrop.querySelector('#vfxCloseBtn')?.addEventListener('click', () => {
      this.close();
    });

    this.backdrop.querySelector('#vfxResetDefaultBtn')?.addEventListener('click', () => {
      resetActiveVfxConfig();
      this.renderInspector();
      this.syncShareCodeInput();
      this.triggerPreviewBurst();
      this.showStatus('Reset Qi aura & burst settings to Emerald Sovereign');
    });

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-vfx-subject]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const subj = btn.dataset.vfxSubject as VfxPreviewSubject;
        if (subj === 'serpent' || subj === 'human' || subj === 'soul_hall') {
          this.subject = subj;
          this.syncSubjectButtons();
          this.previewStage?.setSubject(subj);
        }
      });
    });

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-vfx-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.vfxTab as VfxEditorTab;
        if (tab === 'aura' || tab === 'burst' || tab === 'presets') {
          this.activeTab = tab;
          this.backdrop.querySelectorAll<HTMLButtonElement>('[data-vfx-tab]').forEach((tBtn) => {
            const active = tBtn.dataset.vfxTab === tab;
            tBtn.classList.toggle('is-active', active);
            tBtn.setAttribute('aria-selected', active ? 'true' : 'false');
          });
          this.renderInspector();
        }
      });
    });

    this.backdrop.querySelector('#vfxTriggerBurstBtn')?.addEventListener('click', () => {
      this.triggerPreviewBurst();
    });

    const autoBtn = this.backdrop.querySelector<HTMLButtonElement>('#vfxAutoPulseBtn');
    autoBtn?.addEventListener('click', () => {
      this.autoPulse = !this.autoPulse;
      autoBtn.classList.toggle('is-active', this.autoPulse);
      autoBtn.setAttribute('aria-pressed', this.autoPulse ? 'true' : 'false');
      autoBtn.textContent = this.autoPulse ? 'Auto Pulse: On' : 'Auto Pulse: Off';
      if (this.autoPulse) this.triggerPreviewBurst();
    });

    const motionBtn = this.backdrop.querySelector<HTMLButtonElement>('#vfxMotionBtn');
    motionBtn?.addEventListener('click', () => {
      this.sprintMotion = !this.sprintMotion;
      motionBtn.classList.toggle('is-active', this.sprintMotion);
      motionBtn.setAttribute('aria-pressed', this.sprintMotion ? 'true' : 'false');
      motionBtn.textContent = this.sprintMotion ? 'Motion: Sprint' : 'Motion: Idle';
    });

    const coneBtn = this.backdrop.querySelector<HTMLButtonElement>('#vfxConeBtn');
    coneBtn?.addEventListener('click', () => {
      this.directionalCone = !this.directionalCone;
      coneBtn.classList.toggle('is-active', this.directionalCone);
      coneBtn.setAttribute('aria-pressed', this.directionalCone ? 'true' : 'false');
      coneBtn.textContent = this.directionalCone ? 'Shape: Cone' : 'Shape: Radial';
      this.triggerPreviewBurst();
    });

    const speedBtn = this.backdrop.querySelector<HTMLButtonElement>('#vfxSpeedBtn');
    speedBtn?.addEventListener('click', () => {
      const steps = [1.0, 0.5, 0.25];
      const idx = steps.indexOf(this.simSpeed);
      this.simSpeed = steps[(idx + 1) % steps.length];
      speedBtn.textContent = `Speed: ${this.simSpeed.toFixed(this.simSpeed === 0.25 ? 2 : 1)}x`;
    });

    this.backdrop.querySelector('#vfxResetCamBtn')?.addEventListener('click', () => {
      this.previewStage?.resetCamera();
    });

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-vfx-audition]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const st = btn.dataset.vfxAudition as ElementalBurstStyle;
        this.auditionStyle = st;
        this.backdrop.querySelectorAll<HTMLButtonElement>('[data-vfx-audition]').forEach((b) => {
          b.classList.toggle('is-active', b.dataset.vfxAudition === st);
        });
        this.triggerPreviewBurst(st);
      });
    });

    this.backdrop.querySelector('#vfxCopyCodeBtn')?.addEventListener('click', () => {
      const code = encodeVfxShareCode(getActiveVfxConfig());
      this.shareCodeInput.value = code;
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(code).then(
          () => this.showStatus('Copied VFX1 share code to clipboard'),
          () => this.showStatus('Select and copy the VFX1 share code'),
        );
      } else {
        this.shareCodeInput.select();
        this.showStatus('VFX1 share code ready to copy');
      }
    });

    this.backdrop.querySelector('#vfxImportCodeBtn')?.addEventListener('click', () => {
      const decoded = decodeVfxShareCode(this.shareCodeInput.value);
      if (!decoded) {
        this.showStatus('Invalid share code — expected VFX1|...');
        return;
      }
      patchActiveVfxConfig(() => decoded);
      this.renderInspector();
      this.syncShareCodeInput();
      this.triggerPreviewBurst();
      this.showStatus('Imported VFX share code successfully');
    });
  }

  private renderSwatchRow(
    target: 'auraPrimary' | 'auraSecondary' | 'burstPrimary' | 'burstSecondary',
    currentHex: number,
  ): string {
    return `
      <div class="vfx-swatch-row">
        ${VFX_COLOR_SWATCHES.map((sw) => {
          const css = hexNumberToCss(sw.hex);
          const active = sw.hex === currentHex;
          return `
            <button
              type="button"
              class="vfx-swatch-btn ${active ? 'is-active' : ''}"
              style="background:${css}"
              title="${escapeHtml(sw.label)}"
              aria-label="${escapeHtml(sw.label)}"
              data-swatch-target="${target}"
              data-swatch-hex="${sw.hex}"
            ></button>
          `;
        }).join('')}
      </div>
    `;
  }

  private renderSliderRow(params: {
    id: string;
    label: string;
    value: number;
    min: number;
    max: number;
    step: number;
    display: string;
  }): string {
    return `
      <div class="vfx-slider-row">
        <div class="vfx-slider-head">
          <label for="${params.id}">${escapeHtml(params.label)}</label>
          <span class="vfx-slider-val" id="${params.id}Val">${escapeHtml(params.display)}</span>
        </div>
        <input
          type="range"
          id="${params.id}"
          class="vfx-range"
          min="${params.min}"
          max="${params.max}"
          step="${params.step}"
          value="${params.value}"
        />
      </div>
    `;
  }

  private renderInspector(): void {
    const cfg = getActiveVfxConfig();

    if (this.activeTab === 'aura') {
      const a = cfg.aura;
      this.studioBodyEl.innerHTML = `
        <div class="vfx-panel-stack">
          <div class="vfx-toggle-row">
            <div>
              <div class="vfx-row-title">Enable Qi Aura Particles</div>
              <div class="vfx-row-sub">Coiled serpent ribbon, rising flame wisps &amp; rune sparks</div>
            </div>
            <button type="button" class="vfx-switch ${a.enabled ? 'is-on' : ''}" id="vfxAuraEnabledBtn" aria-pressed="${a.enabled}">
              ${a.enabled ? 'On' : 'Off'}
            </button>
          </div>

          <div class="vfx-toggle-row">
            <div>
              <div class="vfx-row-title">Match Realm / Faction Palette</div>
              <div class="vfx-row-sub">${a.matchRealmColors ? 'Automatically tints by stage & faction' : 'Locked to your custom primary & secondary colors'}</div>
            </div>
            <button type="button" class="vfx-switch ${a.matchRealmColors ? 'is-on' : ''}" id="vfxAuraRealmColorBtn" aria-pressed="${a.matchRealmColors}">
              ${a.matchRealmColors ? 'Auto' : 'Custom'}
            </button>
          </div>

          <div class="vfx-color-section ${a.matchRealmColors ? 'is-dimmed' : ''}">
            <div class="vfx-color-grid">
              <label class="vfx-color-box">
                <span>Primary Qi</span>
                <input type="color" id="vfxAuraPrimaryPicker" value="${hexNumberToCss(a.primaryColorHex)}" />
              </label>
              <label class="vfx-color-box">
                <span>Secondary Qi</span>
                <input type="color" id="vfxAuraSecondaryPicker" value="${hexNumberToCss(a.secondaryColorHex)}" />
              </label>
            </div>
            <div class="vfx-sub-label">Primary Swatches</div>
            ${this.renderSwatchRow('auraPrimary', a.primaryColorHex)}
            <div class="vfx-sub-label">Secondary Swatches</div>
            ${this.renderSwatchRow('auraSecondary', a.secondaryColorHex)}
          </div>

          <div class="vfx-sliders-group">
            ${this.renderSliderRow({
              id: 'vfxAuraDensity',
              label: 'Particle Density',
              value: a.density,
              min: 0.15,
              max: 1.0,
              step: 0.01,
              display: `${Math.round(a.density * 100)}%`,
            })}
            ${this.renderSliderRow({
              id: 'vfxAuraScale',
              label: 'Orbit & Helix Spread',
              value: a.auraScale,
              min: 0.55,
              max: 1.85,
              step: 0.02,
              display: `${a.auraScale.toFixed(2)}×`,
            })}
            ${this.renderSliderRow({
              id: 'vfxAuraOpacity',
              label: 'Glow Intensity',
              value: a.opacity,
              min: 0.1,
              max: 1.0,
              step: 0.02,
              display: `${Math.round(a.opacity * 100)}%`,
            })}
            ${this.renderSliderRow({
              id: 'vfxAuraSpeed',
              label: 'Swirl & Ascent Speed',
              value: a.swirlSpeed,
              min: 0.4,
              max: 2.5,
              step: 0.05,
              display: `${a.swirlSpeed.toFixed(2)}×`,
            })}
            ${this.renderSliderRow({
              id: 'vfxAuraSize',
              label: 'Particle Size',
              value: a.particleSize,
              min: 0.55,
              max: 2.0,
              step: 0.05,
              display: `${a.particleSize.toFixed(2)}×`,
            })}
          </div>

          <div class="vfx-band-mixer">
            <div class="vfx-row-title">3-Layer Aura Mixer</div>
            ${this.renderSliderRow({
              id: 'vfxBandSpine',
              label: 'Spine Ribbon / Double-Helix',
              value: a.bandWeights.spine,
              min: 0,
              max: 1,
              step: 0.05,
              display: `${Math.round(a.bandWeights.spine * 100)}%`,
            })}
            ${this.renderSliderRow({
              id: 'vfxBandWisps',
              label: 'Buoyant Qi Flame Wisps',
              value: a.bandWeights.wisps,
              min: 0,
              max: 1,
              step: 0.05,
              display: `${Math.round(a.bandWeights.wisps * 100)}%`,
            })}
            ${this.renderSliderRow({
              id: 'vfxBandRunes',
              label: 'Orbiting Rune & Halo Sparks',
              value: a.bandWeights.runes,
              min: 0,
              max: 1,
              step: 0.05,
              display: `${Math.round(a.bandWeights.runes * 100)}%`,
            })}
          </div>
        </div>
      `;
      this.bindAuraInspectorEvents();
      return;
    }

    if (this.activeTab === 'burst') {
      const b = cfg.burst;
      this.studioBodyEl.innerHTML = `
        <div class="vfx-panel-stack">
          <div class="vfx-toggle-row">
            <div>
              <div class="vfx-row-title">Enable Elemental Spell Bursts</div>
              <div class="vfx-row-sub">Detonations on casts, cannons, hits &amp; Lotus ultimates</div>
            </div>
            <button type="button" class="vfx-switch ${b.enabled ? 'is-on' : ''}" id="vfxBurstEnabledBtn" aria-pressed="${b.enabled}">
              ${b.enabled ? 'On' : 'Off'}
            </button>
          </div>

          <div class="vfx-style-block">
            <div class="vfx-row-title">Elemental Burst Archetype</div>
            <div class="vfx-style-grid">
              ${BURST_STYLE_OPTIONS.map(
                (opt) => `
                  <button
                    type="button"
                    class="vfx-style-chip ${b.styleOverride === opt.id ? 'is-active' : ''}"
                    data-burst-style="${opt.id}"
                  >${escapeHtml(opt.label)}</button>
                `,
              ).join('')}
            </div>
          </div>

          <div class="vfx-toggle-row">
            <div>
              <div class="vfx-row-title">Override Burst Palette</div>
              <div class="vfx-row-sub">${b.customColors ? 'Using your custom burst colors' : 'Using authentic elemental spell colors'}</div>
            </div>
            <button type="button" class="vfx-switch ${b.customColors ? 'is-on' : ''}" id="vfxBurstCustomColorBtn" aria-pressed="${b.customColors}">
              ${b.customColors ? 'Custom' : 'Element'}
            </button>
          </div>

          <div class="vfx-color-section ${b.customColors ? '' : 'is-dimmed'}">
            <div class="vfx-color-grid">
              <label class="vfx-color-box">
                <span>Core Spark</span>
                <input type="color" id="vfxBurstPrimaryPicker" value="${hexNumberToCss(b.primaryColorHex)}" />
              </label>
              <label class="vfx-color-box">
                <span>Outer Rim</span>
                <input type="color" id="vfxBurstSecondaryPicker" value="${hexNumberToCss(b.secondaryColorHex)}" />
              </label>
            </div>
            <div class="vfx-sub-label">Core Swatches</div>
            ${this.renderSwatchRow('burstPrimary', b.primaryColorHex)}
            <div class="vfx-sub-label">Rim Swatches</div>
            ${this.renderSwatchRow('burstSecondary', b.secondaryColorHex)}
          </div>

          <div class="vfx-sliders-group">
            ${this.renderSliderRow({
              id: 'vfxBurstRadius',
              label: 'Explosion Radius',
              value: b.radiusScale,
              min: 0.55,
              max: 2.0,
              step: 0.05,
              display: `${b.radiusScale.toFixed(2)}×`,
            })}
            ${this.renderSliderRow({
              id: 'vfxBurstDuration',
              label: 'Burst Duration',
              value: b.durationScale,
              min: 0.55,
              max: 2.0,
              step: 0.05,
              display: `${b.durationScale.toFixed(2)}×`,
            })}
            ${this.renderSliderRow({
              id: 'vfxBurstIntensity',
              label: 'Launch Velocity',
              value: b.intensityScale,
              min: 0.55,
              max: 2.0,
              step: 0.05,
              display: `${b.intensityScale.toFixed(2)}×`,
            })}
            ${this.renderSliderRow({
              id: 'vfxBurstSize',
              label: 'Spark Size',
              value: b.particleSize,
              min: 0.55,
              max: 2.0,
              step: 0.05,
              display: `${b.particleSize.toFixed(2)}×`,
            })}
            ${this.renderSliderRow({
              id: 'vfxBurstPetals',
              label: 'Lotus Mandala Petals',
              value: b.petalCount,
              min: 4,
              max: 12,
              step: 1,
              display: `${b.petalCount} Petals`,
            })}
            ${this.renderSliderRow({
              id: 'vfxBurstTwist',
              label: 'Vortex Twist & Arc',
              value: b.twistStrength,
              min: 0,
              max: 2.2,
              step: 0.05,
              display: `${b.twistStrength.toFixed(2)}×`,
            })}
          </div>
        </div>
      `;
      this.bindBurstInspectorEvents();
      return;
    }

    const userPresets = loadUserVfxPresets();
    const renderPresetCard = (p: (typeof CURATED_VFX_PRESETS)[number]) => {
      const active = cfg.activePresetId === p.id;
      const c1 = hexNumberToCss(p.config.aura.primaryColorHex);
      const c2 = hexNumberToCss(p.config.aura.secondaryColorHex);
      return `
        <div class="vfx-preset-card ${active ? 'is-active' : ''}">
          <button type="button" class="vfx-preset-apply" data-apply-preset="${escapeHtml(p.id)}">
            <span class="vfx-preset-swatch" style="background:linear-gradient(135deg, ${c1}, ${c2})"></span>
            <span class="vfx-preset-copy">
              <strong>${escapeHtml(p.name)}</strong>
              <span>${escapeHtml(p.subtitle)}</span>
            </span>
          </button>
          ${
            !p.builtin
              ? `<button type="button" class="vfx-preset-del" data-delete-preset="${escapeHtml(p.id)}" aria-label="Delete ${escapeHtml(p.name)}">×</button>`
              : ''
          }
        </div>
      `;
    };

    this.studioBodyEl.innerHTML = `
      <div class="vfx-panel-stack">
        <div class="vfx-save-preset-box">
          <label class="vfx-row-title" for="vfxNewPresetName">Save Current Look as Preset</label>
          <div class="vfx-save-preset-row">
            <input type="text" id="vfxNewPresetName" class="vfx-text-input" maxlength="36" placeholder="e.g. Crimson Lotus Sovereign" />
            <button type="button" class="vfx-mini-btn is-accent" id="vfxSavePresetBtn">Save Preset</button>
          </div>
        </div>

        ${
          userPresets.length > 0
            ? `
              <div class="vfx-preset-section">
                <div class="vfx-sub-label">Your Saved Presets</div>
                <div class="vfx-preset-list">
                  ${userPresets.map(renderPresetCard).join('')}
                </div>
              </div>
            `
            : ''
        }

        <div class="vfx-preset-section">
          <div class="vfx-sub-label">Curated Cultivation Styles</div>
          <div class="vfx-preset-list">
            ${CURATED_VFX_PRESETS.map(renderPresetCard).join('')}
          </div>
        </div>
      </div>
    `;
    this.bindPresetsInspectorEvents();
  }

  private bindAuraInspectorEvents(): void {
    const update = (fn: (cur: ParticleVfxConfig) => ParticleVfxConfig) => {
      patchActiveVfxConfig(fn);
      this.syncShareCodeInput();
    };

    this.studioBodyEl.querySelector('#vfxAuraEnabledBtn')?.addEventListener('click', () => {
      update((cur) => ({
        ...cur,
        activePresetId: 'custom',
        aura: { ...cur.aura, enabled: !cur.aura.enabled },
      }));
      this.renderInspector();
    });

    this.studioBodyEl.querySelector('#vfxAuraRealmColorBtn')?.addEventListener('click', () => {
      update((cur) => ({
        ...cur,
        activePresetId: 'custom',
        aura: { ...cur.aura, matchRealmColors: !cur.aura.matchRealmColors },
      }));
      this.renderInspector();
    });

    const pPicker = this.studioBodyEl.querySelector<HTMLInputElement>('#vfxAuraPrimaryPicker');
    pPicker?.addEventListener('input', () => {
      const hex = cssHexToNumber(pPicker.value, 0x3de095);
      update((cur) => ({
        ...cur,
        activePresetId: 'custom',
        aura: { ...cur.aura, matchRealmColors: false, primaryColorHex: hex },
      }));
      this.studioBodyEl.querySelector('#vfxAuraRealmColorBtn')?.classList.remove('is-on');
      this.studioBodyEl.querySelector('.vfx-color-section')?.classList.remove('is-dimmed');
    });

    const sPicker = this.studioBodyEl.querySelector<HTMLInputElement>('#vfxAuraSecondaryPicker');
    sPicker?.addEventListener('input', () => {
      const hex = cssHexToNumber(sPicker.value, 0xf2c14e);
      update((cur) => ({
        ...cur,
        activePresetId: 'custom',
        aura: { ...cur.aura, matchRealmColors: false, secondaryColorHex: hex },
      }));
      this.studioBodyEl.querySelector('#vfxAuraRealmColorBtn')?.classList.remove('is-on');
      this.studioBodyEl.querySelector('.vfx-color-section')?.classList.remove('is-dimmed');
    });

    this.studioBodyEl.querySelectorAll<HTMLButtonElement>('[data-swatch-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.swatchTarget;
        const hex = Number(btn.dataset.swatchHex);
        if (!Number.isFinite(hex)) return;
        update((cur) => ({
          ...cur,
          activePresetId: 'custom',
          aura: {
            ...cur.aura,
            matchRealmColors: false,
            primaryColorHex: target === 'auraPrimary' ? hex : cur.aura.primaryColorHex,
            secondaryColorHex: target === 'auraSecondary' ? hex : cur.aura.secondaryColorHex,
          },
        }));
        this.renderInspector();
      });
    });

    const bindRange = (
      id: string,
      formatVal: (v: number) => string,
      applyVal: (cur: ParticleVfxConfig, v: number) => ParticleVfxConfig,
    ) => {
      const inp = this.studioBodyEl.querySelector<HTMLInputElement>(`#${id}`);
      const valEl = this.studioBodyEl.querySelector(`#${id}Val`);
      inp?.addEventListener('input', () => {
        const v = Number(inp.value);
        if (valEl) valEl.textContent = formatVal(v);
        update((cur) => applyVal(cur, v));
      });
    };

    bindRange(
      'vfxAuraDensity',
      (v) => `${Math.round(v * 100)}%`,
      (cur, v) => ({ ...cur, activePresetId: 'custom', aura: { ...cur.aura, density: v } }),
    );
    bindRange(
      'vfxAuraScale',
      (v) => `${v.toFixed(2)}×`,
      (cur, v) => ({ ...cur, activePresetId: 'custom', aura: { ...cur.aura, auraScale: v } }),
    );
    bindRange(
      'vfxAuraOpacity',
      (v) => `${Math.round(v * 100)}%`,
      (cur, v) => ({ ...cur, activePresetId: 'custom', aura: { ...cur.aura, opacity: v } }),
    );
    bindRange(
      'vfxAuraSpeed',
      (v) => `${v.toFixed(2)}×`,
      (cur, v) => ({ ...cur, activePresetId: 'custom', aura: { ...cur.aura, swirlSpeed: v } }),
    );
    bindRange(
      'vfxAuraSize',
      (v) => `${v.toFixed(2)}×`,
      (cur, v) => ({ ...cur, activePresetId: 'custom', aura: { ...cur.aura, particleSize: v } }),
    );
    bindRange(
      'vfxBandSpine',
      (v) => `${Math.round(v * 100)}%`,
      (cur, v) => ({
        ...cur,
        activePresetId: 'custom',
        aura: { ...cur.aura, bandWeights: { ...cur.aura.bandWeights, spine: v } },
      }),
    );
    bindRange(
      'vfxBandWisps',
      (v) => `${Math.round(v * 100)}%`,
      (cur, v) => ({
        ...cur,
        activePresetId: 'custom',
        aura: { ...cur.aura, bandWeights: { ...cur.aura.bandWeights, wisps: v } },
      }),
    );
    bindRange(
      'vfxBandRunes',
      (v) => `${Math.round(v * 100)}%`,
      (cur, v) => ({
        ...cur,
        activePresetId: 'custom',
        aura: { ...cur.aura, bandWeights: { ...cur.aura.bandWeights, runes: v } },
      }),
    );
  }

  private bindBurstInspectorEvents(): void {
    const update = (fn: (cur: ParticleVfxConfig) => ParticleVfxConfig) => {
      patchActiveVfxConfig(fn);
      this.syncShareCodeInput();
    };

    this.studioBodyEl.querySelector('#vfxBurstEnabledBtn')?.addEventListener('click', () => {
      update((cur) => ({
        ...cur,
        activePresetId: 'custom',
        burst: { ...cur.burst, enabled: !cur.burst.enabled },
      }));
      this.renderInspector();
      this.triggerPreviewBurst();
    });

    this.studioBodyEl.querySelectorAll<HTMLButtonElement>('[data-burst-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const st = btn.dataset.burstStyle as 'auto' | ElementalBurstStyle;
        update((cur) => ({
          ...cur,
          activePresetId: 'custom',
          burst: { ...cur.burst, styleOverride: st },
        }));
        this.renderInspector();
        this.triggerPreviewBurst(st === 'auto' ? this.auditionStyle : st);
      });
    });

    this.studioBodyEl.querySelector('#vfxBurstCustomColorBtn')?.addEventListener('click', () => {
      update((cur) => ({
        ...cur,
        activePresetId: 'custom',
        burst: { ...cur.burst, customColors: !cur.burst.customColors },
      }));
      this.renderInspector();
      this.triggerPreviewBurst();
    });

    const pPicker = this.studioBodyEl.querySelector<HTMLInputElement>('#vfxBurstPrimaryPicker');
    pPicker?.addEventListener('input', () => {
      const hex = cssHexToNumber(pPicker.value, 0xff6b35);
      update((cur) => ({
        ...cur,
        activePresetId: 'custom',
        burst: { ...cur.burst, customColors: true, primaryColorHex: hex },
      }));
      this.studioBodyEl.querySelector('.vfx-color-section')?.classList.remove('is-dimmed');
    });
    pPicker?.addEventListener('change', () => this.triggerPreviewBurst());

    const sPicker = this.studioBodyEl.querySelector<HTMLInputElement>('#vfxBurstSecondaryPicker');
    sPicker?.addEventListener('input', () => {
      const hex = cssHexToNumber(sPicker.value, 0xffd24d);
      update((cur) => ({
        ...cur,
        activePresetId: 'custom',
        burst: { ...cur.burst, customColors: true, secondaryColorHex: hex },
      }));
      this.studioBodyEl.querySelector('.vfx-color-section')?.classList.remove('is-dimmed');
    });
    sPicker?.addEventListener('change', () => this.triggerPreviewBurst());

    this.studioBodyEl.querySelectorAll<HTMLButtonElement>('[data-swatch-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.swatchTarget;
        const hex = Number(btn.dataset.swatchHex);
        if (!Number.isFinite(hex)) return;
        update((cur) => ({
          ...cur,
          activePresetId: 'custom',
          burst: {
            ...cur.burst,
            customColors: true,
            primaryColorHex: target === 'burstPrimary' ? hex : cur.burst.primaryColorHex,
            secondaryColorHex: target === 'burstSecondary' ? hex : cur.burst.secondaryColorHex,
          },
        }));
        this.renderInspector();
        this.triggerPreviewBurst();
      });
    });

    const bindRange = (
      id: string,
      formatVal: (v: number) => string,
      applyVal: (cur: ParticleVfxConfig, v: number) => ParticleVfxConfig,
    ) => {
      const inp = this.studioBodyEl.querySelector<HTMLInputElement>(`#${id}`);
      const valEl = this.studioBodyEl.querySelector(`#${id}Val`);
      inp?.addEventListener('input', () => {
        const v = Number(inp.value);
        if (valEl) valEl.textContent = formatVal(v);
        update((cur) => applyVal(cur, v));
      });
      inp?.addEventListener('change', () => {
        this.triggerPreviewBurst();
      });
    };

    bindRange(
      'vfxBurstRadius',
      (v) => `${v.toFixed(2)}×`,
      (cur, v) => ({ ...cur, activePresetId: 'custom', burst: { ...cur.burst, radiusScale: v } }),
    );
    bindRange(
      'vfxBurstDuration',
      (v) => `${v.toFixed(2)}×`,
      (cur, v) => ({ ...cur, activePresetId: 'custom', burst: { ...cur.burst, durationScale: v } }),
    );
    bindRange(
      'vfxBurstIntensity',
      (v) => `${v.toFixed(2)}×`,
      (cur, v) => ({ ...cur, activePresetId: 'custom', burst: { ...cur.burst, intensityScale: v } }),
    );
    bindRange(
      'vfxBurstSize',
      (v) => `${v.toFixed(2)}×`,
      (cur, v) => ({ ...cur, activePresetId: 'custom', burst: { ...cur.burst, particleSize: v } }),
    );
    bindRange(
      'vfxBurstPetals',
      (v) => `${Math.round(v)} Petals`,
      (cur, v) => ({ ...cur, activePresetId: 'custom', burst: { ...cur.burst, petalCount: Math.round(v) } }),
    );
    bindRange(
      'vfxBurstTwist',
      (v) => `${v.toFixed(2)}×`,
      (cur, v) => ({ ...cur, activePresetId: 'custom', burst: { ...cur.burst, twistStrength: v } }),
    );
  }

  private bindPresetsInspectorEvents(): void {
    this.studioBodyEl.querySelector('#vfxSavePresetBtn')?.addEventListener('click', () => {
      const inp = this.studioBodyEl.querySelector<HTMLInputElement>('#vfxNewPresetName');
      const name = inp?.value.trim() || 'Custom Qi Style';
      saveUserVfxPreset(name);
      this.renderInspector();
      this.syncShareCodeInput();
      this.showStatus(`Saved preset "${name}"`);
    });

    this.studioBodyEl.querySelectorAll<HTMLButtonElement>('[data-apply-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.applyPreset;
        if (!id) return;
        const applied = applyVfxPresetById(id);
        if (applied) {
          this.renderInspector();
          this.syncShareCodeInput();
          this.triggerPreviewBurst();
          this.showStatus('Applied preset across World & Arena');
        }
      });
    });

    this.studioBodyEl.querySelectorAll<HTMLButtonElement>('[data-delete-preset]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.deletePreset;
        if (!id) return;
        deleteUserVfxPreset(id);
        this.renderInspector();
        this.showStatus('Removed custom preset');
      });
    });
  }

  private mountPreviewStage(): PreviewStageHandle {
    const mountEl = this.canvasMount;
    mountEl.innerHTML = '';

    const isSoftwareGl = detectSoftwareGl();
    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    const dpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(dpr);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const width = Math.max(320, mountEl.clientWidth || 640);
    const height = Math.max(260, mountEl.clientHeight || 480);
    renderer.setSize(width, height);
    mountEl.appendChild(renderer.domElement);

    const onContextLost = (ev: Event) => {
      ev.preventDefault();
      this.showStatus('Preview graphics context paused — restoring…');
    };
    const onContextRestored = () => {
      this.showStatus('Preview graphics context restored');
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x071012);
    scene.fog = new THREE.FogExp2(0x071012, 0.022);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    roomEnv.dispose();
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(46, width / height, 0.1, 140);
    const defaultCamPos = new THREE.Vector3(0, 4.4, 8.8);
    const defaultCamTarget = new THREE.Vector3(0, 1.35, 0);
    camera.position.copy(defaultCamPos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.target.copy(defaultCamTarget);
    controls.minDistance = 3.6;
    controls.maxDistance = 17.0;
    controls.minPolarAngle = 0.22;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.update();

    // 3-Point Warm / Cool Studio Lighting
    const hemiLight = new THREE.HemisphereLight(0x8be9fd, 0x101816, 0.72);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffe7c2, 2.35);
    keyLight.position.set(6, 11, 7);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -7;
    keyLight.shadow.camera.right = 7;
    keyLight.shadow.camera.top = 7;
    keyLight.shadow.camera.bottom = -7;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x3de095, 1.35);
    rimLight.position.set(-7, 5.5, -6);
    scene.add(rimLight);

    // Grounded Obsidian Trial Dais + Rune Ring + 4 Stone Pillars
    const daisGroup = new THREE.Group();
    scene.add(daisGroup);

    const basaltMat = new THREE.MeshStandardMaterial({
      color: 0x132022,
      roughness: 0.72,
      metalness: 0.18,
    });
    const trimGoldMat = new THREE.MeshStandardMaterial({
      color: 0xd4a948,
      roughness: 0.28,
      metalness: 0.85,
    });
    const runeMat = new THREE.MeshBasicMaterial({
      color: 0x3de095,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const outerBase = new THREE.Mesh(new THREE.CylinderGeometry(5.6, 6.2, 0.42, 48), basaltMat);
    outerBase.position.y = -0.21;
    outerBase.receiveShadow = true;
    daisGroup.add(outerBase);

    const innerCap = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 4.55, 0.12, 48), basaltMat);
    innerCap.position.y = 0.06;
    innerCap.receiveShadow = true;
    daisGroup.add(innerCap);

    const goldBevel = new THREE.Mesh(new THREE.TorusGeometry(4.48, 0.05, 8, 64), trimGoldMat);
    goldBevel.rotation.x = Math.PI / 2;
    goldBevel.position.y = 0.12;
    daisGroup.add(goldBevel);

    const runeRing = new THREE.Mesh(new THREE.RingGeometry(2.35, 2.52, 48), runeMat);
    runeRing.rotation.x = -Math.PI / 2;
    runeRing.position.y = 0.135;
    daisGroup.add(runeRing);

    const pillarGeo = new THREE.CylinderGeometry(0.18, 0.26, 1.5, 8);
    const capGeo = new THREE.OctahedronGeometry(0.2, 0);
    for (let i = 0; i < 4; i += 1) {
      const ang = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const px = Math.cos(ang) * 4.9;
      const pz = Math.sin(ang) * 4.9;
      const pillar = new THREE.Mesh(pillarGeo, basaltMat);
      pillar.position.set(px, 0.75, pz);
      pillar.castShadow = !isSoftwareGl;
      pillar.receiveShadow = true;
      daisGroup.add(pillar);

      const crystal = new THREE.Mesh(capGeo, trimGoldMat);
      crystal.position.set(px, 1.68, pz);
      daisGroup.add(crystal);
    }

    // Shared procedural textures for Avatar Models
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const scaleMap = createSnakeScaleTexture(maxAniso);
    const contactShadow = createContactShadowTexture();
    const modelRes: ModelResources = {
      scaleMap,
      contactShadow,
      biome: 'mountain',
      castShadows: !isSoftwareGl,
    };

    // 1. Coiled Serpent Subject
    const serpentGroup = new THREE.Group();
    const serpentHead = createSerpentHead(modelRes);
    serpentGroup.add(serpentHead.group);
    const segBodyGeo = new THREE.SphereGeometry(0.36, 12, 10);
    const segCrestGeo = new THREE.ConeGeometry(0.11, 0.24, 6);
    const segBellyGeo = new THREE.SphereGeometry(0.28, 10, 8);
    const segBodyMat = new THREE.MeshStandardMaterial({
      color: 0x1fc47c,
      map: scaleMap,
      roughness: 0.3,
      metalness: 0.12,
    });
    const segCrestMat = new THREE.MeshStandardMaterial({
      color: 0xf4c44e,
      roughness: 0.32,
      metalness: 0.72,
    });
    const segBellyMat = new THREE.MeshStandardMaterial({
      color: 0xd8ead6,
      roughness: 0.7,
      metalness: 0.04,
    });
    const serpentSegments: THREE.Group[] = [];
    for (let i = 0; i < 7; i += 1) {
      const seg = createSerpentSegment(
        segBodyGeo,
        segCrestGeo,
        segBellyGeo,
        segBodyMat,
        segCrestMat,
        segBellyMat,
        !isSoftwareGl,
      );
      const scale = Math.max(0.55, 1.0 - i * 0.07);
      seg.scale.setScalar(scale);
      serpentGroup.add(seg);
      serpentSegments.push(seg);
    }
    scene.add(serpentGroup);

    // 2. Ascended Human Subject
    const humanRig: AscensionAvatarRig = createAscensionAvatar(modelRes);
    humanRig.group.position.set(0, 0.12, 0);
    humanRig.leftWingPivot.visible = true;
    humanRig.rightWingPivot.visible = true;
    humanRig.auraRing.visible = true;
    scene.add(humanRig.group);

    // 3. Hall of Soul Protector Subject
    const soulRig: ArenaDuelistRig = createSoulHallDuelistRig(dpr);
    soulRig.qiAura.points.visible = false; // preview uses unified studioQiAura
    soulRig.root.position.set(0, 0.12, 0);
    scene.add(soulRig.root);

    // Unified Live Qi Aura & Elemental Burst Engines
    const studioQiAura = new QiAuraParticleSystem(176, dpr, 4099);
    scene.add(studioQiAura.points);

    const studioBursts = new ElementalSpellBurstSystem(dpr, 12, 160);
    scene.add(studioBursts.group);

    // Pre-allocated math scratch objects (zero GC per frame)
    const trailScratch = Array.from({ length: 8 }, () => new THREE.Vector3());
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.14);
    const hitPoint = new THREE.Vector3();

    let currentSubject: VfxPreviewSubject = this.subject;
    let castSurge = 0;
    let simTime = 0;
    let autoPulseClock = 0;
    let pointerDownX = 0;
    let pointerDownY = 0;

    const syncSubjectVisibility = () => {
      serpentGroup.visible = currentSubject === 'serpent';
      humanRig.group.visible = currentSubject === 'human';
      soulRig.root.visible = currentSubject === 'soul_hall';
    };
    syncSubjectVisibility();

    const triggerBurst = (
      styleOverride?: ElementalBurstStyle,
      worldX = 0,
      worldZ = 0,
    ) => {
      const cfg = getActiveVfxConfig();
      const baseStyle: ElementalBurstStyle =
        styleOverride ??
        (currentSubject === 'soul_hall' ? 'nether_soul' : this.auditionStyle);
      const yPos = currentSubject === 'serpent' ? 0.65 : 1.35;
      const merged = applyVfxConfigToBurstParams(
        {
          x: worldX,
          y: yPos,
          z: worldZ,
          style: baseStyle,
          radius: 4.1,
          durationSec: 0.72,
          heading: currentSubject === 'serpent' ? serpentHead.group.rotation.y : 0,
          directionalCone: this.directionalCone,
          intensity: 1.12,
        },
        cfg,
      );
      if (merged) {
        studioBursts.spawn(merged);
        castSurge = Math.min(1.5, castSurge + 0.95);
      }
    };

    const onCanvasPointerDown = (e: PointerEvent) => {
      pointerDownX = e.clientX;
      pointerDownY = e.clientY;
    };

    const onCanvasPointerUp = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const moved = Math.hypot(e.clientX - pointerDownX, e.clientY - pointerDownY);
      if (moved > 6) return; // orbit drag, not a click
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      if (raycaster.ray.intersectPlane(groundPlane, hitPoint)) {
        const clampedX = Math.max(-4.5, Math.min(4.5, hitPoint.x));
        const clampedZ = Math.max(-4.5, Math.min(4.5, hitPoint.z));
        const cfg = getActiveVfxConfig();
        const chosen =
          cfg.burst.styleOverride !== 'auto' ? cfg.burst.styleOverride : this.auditionStyle;
        triggerBurst(chosen, clampedX, clampedZ);
      }
    };

    renderer.domElement.addEventListener('pointerdown', onCanvasPointerDown);
    renderer.domElement.addEventListener('pointerup', onCanvasPointerUp);

    const onResize = () => {
      if (stageDisposed) return;
      const nextW = Math.max(320, mountEl.clientWidth || 640);
      const nextH = Math.max(260, mountEl.clientHeight || 480);
      camera.aspect = nextW / nextH;
      camera.updateProjectionMatrix();
      renderer.setSize(nextW, nextH);
      const nextDpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(nextDpr);
      studioQiAura.setPixelRatio(nextDpr);
      studioBursts.setPixelRatio(nextDpr);
    };
    window.addEventListener('resize', onResize);

    let stageDisposed = false;
    let frameId = 0;
    let lastMs = performance.now();

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl.fenceSync === 'function') {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (stageDisposed) {
            if (sync) gl.deleteSync(sync);
            return;
          }
          const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 80);
          }
        };
        frameId = window.setTimeout(poll, 5);
      } else {
        frameId = window.setTimeout(cb, 80);
      }
    };

    const tick = () => {
      if (stageDisposed) return;
      const nowMs = performance.now();
      const rawDt = Math.min(0.05, Math.max(0.001, (nowMs - lastMs) / 1000));
      lastMs = nowMs;
      const dt = rawDt * this.simSpeed;
      simTime += dt;
      castSurge = Math.max(0, castSurge - dt * 2.1);

      if (this.autoPulse) {
        autoPulseClock += dt;
        if (autoPulseClock >= 1.15) {
          autoPulseClock = 0;
          const cfg = getActiveVfxConfig();
          const chosen =
            cfg.burst.styleOverride !== 'auto' ? cfg.burst.styleOverride : this.auditionStyle;
          triggerBurst(chosen);
        }
      } else {
        autoPulseClock = 0;
      }

      const cfg = getActiveVfxConfig();

      // Update subject kinematics & sample aura trail
      let anchorCount = 1;
      let humanBlend = 1.0;
      let defaultPrimary = 0x3de095;
      let defaultSecondary = 0xf2c14e;

      if (currentSubject === 'serpent') {
        humanBlend = 0.0;
        const speedFactor = this.sprintMotion ? 2.1 : 1.05;
        const phase = simTime * speedFactor;
        const hx = Math.sin(phase) * 1.45;
        const hz = Math.sin(phase * 2.0) * 0.85;
        const dx = Math.cos(phase) * 1.45;
        const dz = Math.cos(phase * 2.0) * 1.7;
        serpentHead.group.position.set(hx, 0.14, hz);
        serpentHead.group.rotation.y = Math.atan2(dx, dz);
        serpentHead.tongue.scale.z = 0.85 + Math.sin(simTime * 11) * 0.25;
        trailScratch[0].set(hx, 0.26, hz);

        for (let i = 0; i < serpentSegments.length; i += 1) {
          const lag = phase - (i + 1) * 0.36;
          const sx = Math.sin(lag) * 1.45;
          const sz = Math.sin(lag * 2.0) * 0.85;
          const sdx = Math.cos(lag) * 1.45;
          const sdz = Math.cos(lag * 2.0) * 1.7;
          const seg = serpentSegments[i];
          seg.position.set(sx, 0.14, sz);
          seg.rotation.y = Math.atan2(sdx, sdz);
          trailScratch[i + 1].set(sx, 0.26, sz);
        }
        anchorCount = 8;
      } else if (currentSubject === 'human') {
        humanBlend = 1.0;
        defaultPrimary = 0x38e8ff;
        defaultSecondary = 0xf2c14e;
        const bob = Math.sin(simTime * (this.sprintMotion ? 7.5 : 2.8)) * (this.sprintMotion ? 0.08 : 0.03);
        humanRig.upperBody.position.y = 0.94 + bob;
        humanRig.cloak.rotation.x = 0.16 + (this.sprintMotion ? 0.28 : 0.05) + Math.sin(simTime * 4) * 0.05;
        humanRig.leftArmPivot.rotation.x = this.sprintMotion ? Math.sin(simTime * 7.5) * 0.48 : -0.1;
        humanRig.rightArmPivot.rotation.x = this.sprintMotion ? -Math.sin(simTime * 7.5) * 0.48 : -0.22;
        humanRig.leftLegPivot.rotation.x = this.sprintMotion ? -Math.sin(simTime * 7.5) * 0.45 : 0;
        humanRig.rightLegPivot.rotation.x = this.sprintMotion ? Math.sin(simTime * 7.5) * 0.45 : 0;
        humanRig.auraRing.rotation.z = simTime * 1.3;
        const wingFlap = Math.sin(simTime * 3.2) * 0.14;
        humanRig.leftWingPivot.rotation.y = 0.22 + wingFlap;
        humanRig.rightWingPivot.rotation.y = -0.22 - wingFlap;
        trailScratch[0].set(0, 0.2, 0);
        anchorCount = 1;
      } else {
        humanBlend = 1.0;
        defaultPrimary = 0xe11d48;
        defaultSecondary = 0xc084fc;
        soulRig.haloOrCape.rotation.z = simTime * 1.6;
        soulRig.bodyGroup.position.y = Math.sin(simTime * 2.9) * 0.08;
        soulRig.leftArm.rotation.x = this.sprintMotion ? Math.sin(simTime * 7.0) * 0.4 : -0.15;
        soulRig.rightArm.rotation.x = -Math.PI * 0.25 + Math.sin(simTime * 2.2) * 0.12;
        trailScratch[0].set(0, 0.2, 0);
        anchorCount = 1;
      }

      const auraParams = applyVfxConfigToAuraParams(
        {
          dt,
          timeSec: simTime,
          trailAnchors: trailScratch,
          trailCount: anchorCount,
          primaryColorHex: defaultPrimary,
          secondaryColorHex: defaultSecondary,
          humanBlend,
          density: 0.94,
          boostAmount: this.sprintMotion ? 1.15 : 0.12,
          castSurge,
          auraScale: currentSubject === 'soul_hall' ? 1.12 : 1.02,
          opacity: 0.94,
        },
        cfg,
      );
      studioQiAura.update(auraParams);
      runeMat.color.setHex(auraParams.primaryColorHex);
      runeMat.opacity = 0.25 + (auraParams.opacity ?? 0.9) * 0.25;
      rimLight.color.setHex(auraParams.primaryColorHex);

      studioBursts.update(dt);
      if (!isSoftwareGl) controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    if (isSoftwareGl) {
      frameId = window.setTimeout(tick, 16);
    } else {
      frameId = requestAnimationFrame(tick);
    }

    return {
      triggerBurst,
      setSubject: (subj: VfxPreviewSubject) => {
        currentSubject = subj;
        syncSubjectVisibility();
        triggerBurst();
      },
      resetCamera: () => {
        camera.position.copy(defaultCamPos);
        controls.target.copy(defaultCamTarget);
        controls.update();
      },
      resize: onResize,
      dispose: () => {
        if (stageDisposed) return;
        stageDisposed = true;
        cancelAnimationFrame(frameId);
        clearTimeout(frameId);
        window.removeEventListener('resize', onResize);
        renderer.domElement.removeEventListener('pointerdown', onCanvasPointerDown);
        renderer.domElement.removeEventListener('pointerup', onCanvasPointerUp);
        renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
        renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);

        controls.dispose();
        studioQiAura.dispose();
        studioBursts.dispose();
        soulRig.qiAura.dispose();

        scene.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.geometry) mesh.geometry.dispose();
          if (mesh.material) {
            if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
            else mesh.material.dispose();
          }
        });

        scaleMap.dispose();
        contactShadow.dispose();
        envTarget.dispose();
        renderer.dispose();
        mountEl.innerHTML = '';
      },
    };
  }
}
