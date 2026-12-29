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
  const fragment = document.createDocumentFragment();
  for (const [index, card] of cards.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'spatial-screen';
    button.dataset.spatialTab = card.id;
    if (card.selected) button.classList.add('selected');
    button.setAttribute('aria-label', `Open ${card.title}`);
    const indexLabel = document.createElement('span');
    indexLabel.className = 'spatial-screen-number';
    indexLabel.textContent = `PANEL ${String(index + 1).padStart(2, '0')}`;
    const symbol = document.createElement('span');
    symbol.className = 'spatial-screen-symbol';
    symbol.textContent = card.title.trim().slice(0, 1).toUpperCase() || '•';
    const title = document.createElement('strong');
    title.textContent = card.title;
    const address = document.createElement('small');
    address.textContent = card.address;
    const status = document.createElement('span');
    status.className = 'spatial-screen-status';
    status.textContent = card.selected ? 'Selected · reopen' : 'Sleeping · open';
    button.append(indexLabel, symbol, title, address, status);
    button.addEventListener('click', () => onSelect(card.id));
    const wrapper = document.createElement('div');
    wrapper.className = 'spatial-card';
    wrapper.append(button);
    if (onClose && cards.length > 1) {
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'spatial-close';
      close.textContent = '×';
      close.setAttribute('aria-label', `Close ${card.title}`);
      close.addEventListener('click', () => onClose(card.id));
      wrapper.append(close);
    }
    fragment.append(wrapper);
  }
  container.replaceChildren(fragment);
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
