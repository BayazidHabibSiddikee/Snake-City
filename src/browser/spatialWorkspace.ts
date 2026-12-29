import type { ChromiumTab } from '../browser';

export interface SpatialTabCard { id: string; title: string; address: string; selected: boolean; }

/** Metadata only: never mount a web page, request a preview, or record its contents. */
export function spatialTabCards(tabs: readonly ChromiumTab[], activeId: string, allowed: (url: string) => boolean): SpatialTabCard[] {
  return tabs.filter(tab => allowed(tab.url)).map(tab => ({
    id: tab.id,
    title: tab.title || 'New tab',
    address: tab.displayUrl || tab.url,
    selected: tab.id === activeId,
  }));
}

export function spatialViewportKind(overview: boolean, tools: boolean, native: boolean, internal: boolean): 'none' | 'frame' | 'native' {
  if (overview || tools) return 'none';
  return native && !internal ? 'native' : 'frame';
}

export function renderSpatialTabCards(container: HTMLElement, cards: readonly SpatialTabCard[], onSelect: (id: string) => void, onClose?: (id: string) => void): void {
  const old = new Map([...container.querySelectorAll<HTMLElement>('.spatial-card[data-card-id]')].map(el => [el.dataset.cardId!, el]));
  for (const [index, card] of cards.entries()) {
    let wrapper = old.get(card.id);
    if (!wrapper) {
      wrapper = document.createElement('div');
      wrapper.className = 'spatial-card';
      wrapper.dataset.cardId = card.id;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'spatial-screen';
      button.dataset.spatialTab = card.id;
      const indexLabel = document.createElement('span'); indexLabel.className = 'spatial-screen-number';
      const symbol = document.createElement('span'); symbol.className = 'spatial-screen-symbol';
      const title = document.createElement('strong');
      const address = document.createElement('small');
      const status = document.createElement('span'); status.className = 'spatial-screen-status';
      button.append(indexLabel, symbol, title, address, status);
      button.addEventListener('click', () => onSelect(card.id));
      wrapper.append(button);
      if (onClose) {
        const close = document.createElement('button'); close.type = 'button'; close.className = 'spatial-close'; close.textContent = '×';
        close.addEventListener('click', () => onClose(card.id)); wrapper.append(close);
      }
    }
    old.delete(card.id);
    const button = wrapper.querySelector<HTMLButtonElement>('.spatial-screen')!;
    button.classList.toggle('selected', card.selected);
    button.setAttribute('aria-label', `Open ${card.title}`);
    button.querySelector('.spatial-screen-number')!.textContent = `PANEL ${String(index + 1).padStart(2, '0')}`;
    button.querySelector('.spatial-screen-symbol')!.textContent = card.title.trim().slice(0, 1).toUpperCase() || '•';
    button.querySelector('strong')!.textContent = card.title;
    button.querySelector('small')!.textContent = card.address;
    button.querySelector('.spatial-screen-status')!.textContent = card.selected ? 'Selected · reloads' : 'Sleeping · reloads' ;
    const close = wrapper.querySelector<HTMLButtonElement>('.spatial-close');
    if (close) { close.hidden = cards.length <= 1; close.setAttribute('aria-label', `Close ${card.title}`); }
    if (container.children[index] !== wrapper) container.insertBefore(wrapper, container.children[index] ?? null);
  }
  for (const unused of old.values()) unused.remove();
}

/** Save a committed HTTP(S) navigation for reload, preserving explicit Back/Forward. */
export function commitSpatialLocation(tab: ChromiumTab, raw: string, replace: boolean): boolean {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
  const next = url.href;
  if (next === tab.url) return true;
  tab.url = next;
  tab.displayUrl = next;
  if (replace) {
    tab.history[tab.historyIndex] = next;
  } else {
    tab.history = tab.history.slice(0, tab.historyIndex + 1);
    if (tab.history.at(-1) !== next) tab.history.push(next);
    tab.historyIndex = tab.history.length - 1;
  }
  tab.isLoading = false;
  return true;
}

/** Compact, accessible screen controls. Keep existing elements when metadata is unchanged. */
export function renderSpatialFocusDock(container: HTMLElement, cards: readonly SpatialTabCard[], onSelect: (id: string) => void): void {
  const existing = [...container.querySelectorAll<HTMLButtonElement>('button[data-focus-tab]')];
  const focusedId = (document.activeElement as HTMLElement | null)?.dataset.focusTab;
  const previousSelected = existing.find(button => button.getAttribute('aria-current') === 'page')?.dataset.focusTab;
  const sameOrder = cards.length === existing.length && cards.every((card, index) => existing[index].dataset.focusTab === card.id);
  const buttons = sameOrder ? existing : cards.map(card => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'spatial-dock-screen';
    button.dataset.focusTab = card.id;
    const symbol = document.createElement('span');
    symbol.className = 'spatial-dock-symbol';
    const body = document.createElement('span');
    body.className = 'spatial-dock-copy';
    body.append(document.createElement('strong'), document.createElement('small'));
    button.append(symbol, body);
    button.addEventListener('click', () => onSelect(card.id));
    return button;
  });
  cards.forEach((card, index) => {
    const button = buttons[index];
    button.classList.toggle('selected', card.selected);
    if (card.selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
    button.setAttribute('aria-label', `${card.selected ? 'Current screen' : 'Wake screen'}: ${card.title}`);
    button.title = card.address;
    button.querySelector('.spatial-dock-symbol')!.textContent = card.title.trim().slice(0, 1).toUpperCase() || '•';
    button.querySelector('strong')!.textContent = card.title;
    button.querySelector('small')!.textContent = card.selected ? 'Selected' : 'Reloads page';
  });
  if (!sameOrder) {
    const top = container.scrollTop, left = container.scrollLeft;
    container.replaceChildren(...buttons);
    container.scrollTop = top; container.scrollLeft = left;
    buttons.find(button => button.dataset.focusTab === focusedId)?.focus({ preventScroll: true });
  }
  if (previousSelected !== cards.find(card => card.selected)?.id || !sameOrder) revealSelectedSpatialScreen(container);
}

export function revealSelectedSpatialScreen(container: HTMLElement): void {
  const selected = container.querySelector<HTMLElement>('[aria-current="page"]');
  if (!selected || container.clientWidth === 0 || container.clientHeight === 0) return;
  const rail = container.getBoundingClientRect();
  const panel = selected.getBoundingClientRect();
  const dx = panel.left < rail.left ? panel.left - rail.left : panel.right > rail.right ? panel.right - rail.right : 0;
  const dy = panel.top < rail.top ? panel.top - rail.top : panel.bottom > rail.bottom ? panel.bottom - rail.bottom : 0;
  container.scrollLeft += dx; container.scrollTop += dy;
}
