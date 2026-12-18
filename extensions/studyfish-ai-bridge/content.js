(() => {
  const isAssistant = /(^|\.)chatgpt\.com$|(^|\.)chat\.openai\.com$|(^|\.)gemini\.google\.com$|(^|\.)copilot\.microsoft\.com$/i.test(location.hostname);
  let pending = null;
  let panel = null;
  let storagePoll = null;

  const safeText = (value) => String(value || '').slice(0, 120000);

  const receiveFromSnakeCity = (event) => {
    const data = event.data;
    if (event.source !== window || !data || data.source !== 'snake-city') return;
    if (data.type !== 'study-material-request' && data.type !== 'study-material-selection') return;
    pending = {
      assistant: safeText(data.assistant || ''),
      documentName: safeText(data.documentName || 'Study material'),
      format: safeText(data.format || 'document'),
      text: safeText(data.text),
      bytes: data.bytes && data.bytes.byteLength <= 8 * 1024 * 1024 ? data.bytes : null
    };
    void chrome.storage.session.set({ snakeCityPendingMaterial: pending }).catch(() => {});
    if (isAssistant) renderPanel();
  };

  const findComposer = () => document.querySelector('textarea, [contenteditable="true"], [role="textbox"]');

  const insertMaterial = () => {
    if (!pending?.text) return;
    const composer = findComposer();
    if (!composer) {
      panel?.querySelector('.sc-bridge-status').replaceChildren(document.createTextNode('Open a new prompt first, then press Insert again.'));
      return;
    }
    const prefix = `Help me study this material from ${pending.documentName}. Explain it clearly and quiz me after the explanation.\n\n`;
    const value = prefix + pending.text;
    if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(composer, value);
      composer.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      composer.textContent = value;
      composer.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    }
    panel?.querySelector('.sc-bridge-status').replaceChildren(document.createTextNode('Material inserted. Review it before sending.'));
  };

  const renderPanel = () => {
    if (!isAssistant || !pending?.text) return;
    panel?.remove();
    panel = null;
    panel = document.createElement('aside');
    panel.id = 'snake-city-study-bridge';
    panel.innerHTML = `<strong>SnakeCity Study Material</strong><span>${pending.documentName}</span><button type="button" data-sc-action="insert">Insert into prompt</button>${pending.bytes ? '<button type="button" data-sc-action="download">Download original material</button>' : ''}<small class="sc-bridge-status">Review before sending. SnakeCity never auto-submits.</small>`;
    Object.assign(panel.style, { position: 'fixed', zIndex: '2147483647', right: '18px', bottom: '18px', width: '250px', padding: '14px', borderRadius: '12px', background: '#173126', color: '#f2f8f3', boxShadow: '0 12px 40px rgba(0,0,0,.3)', font: '13px/1.4 system-ui, sans-serif', display: 'grid', gap: '8px' });
    const buttons = panel.querySelectorAll('button');
    buttons.forEach((button) => Object.assign(button.style, { border: '0', borderRadius: '7px', padding: '8px', background: '#bce8c9', color: '#173126', fontWeight: '700', cursor: 'pointer' }));
    panel.querySelector('span').style.color = '#bce8c9';
    panel.querySelector('small').style.color = '#c4d8ca';
    panel.querySelector('[data-sc-action="insert"]')?.addEventListener('click', insertMaterial);
    panel.querySelector('[data-sc-action="download"]')?.addEventListener('click', () => {
      if (!pending?.bytes) return;
      const bytes = pending.bytes instanceof Uint8Array ? pending.bytes : new Uint8Array(pending.bytes);
      const blob = new Blob([bytes], { type: pending.format === 'pdf' ? 'application/pdf' : 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = pending.documentName;
      link.click();
      URL.revokeObjectURL(url);
      panel?.querySelector('.sc-bridge-status').replaceChildren(document.createTextNode('Original material downloaded. Upload it to the assistant when ready.'));
    });
    document.documentElement.appendChild(panel);
  };

  const loadPendingMaterial = async () => {
    if (!isAssistant) return false;
    try {
      const result = await chrome.storage.session.get('snakeCityPendingMaterial');
      pending = result.snakeCityPendingMaterial || null;
      if (pending?.text) {
        renderPanel();
        if (storagePoll) clearInterval(storagePoll);
        storagePoll = null;
        return true;
      }
    } catch (_) {
      // The assistant page can still load; the user may retry from SnakeCity.
    }
    return false;
  };

  window.addEventListener('message', receiveFromSnakeCity);
  if (isAssistant) {
    void loadPendingMaterial();
    // The reader opens the assistant immediately after writing session storage.
    // Poll briefly so a fast assistant navigation cannot win that race.
    storagePoll = setInterval(() => { void loadPendingMaterial(); }, 250);
    setTimeout(() => {
      if (storagePoll) clearInterval(storagePoll);
      storagePoll = null;
    }, 10_000);
  }
})();
