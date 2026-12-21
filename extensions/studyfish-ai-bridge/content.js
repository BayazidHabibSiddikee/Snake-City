(() => {
  const isAssistant = /(^|\.)chatgpt\.com$|(^|\.)chat\.openai\.com$|(^|\.)gemini\.google\.com$|(^|\.)copilot\.microsoft\.com$/i.test(location.hostname);
  let pending = null;
  let panel = null;
  let storagePoll = null;

  const safeText = (value) => String(value || '').slice(0, 120000);

  const receiveFromSnakeCity = async (event) => {
    const data = event.data;
    if (isAssistant || event.source !== window || !data || data.source !== 'snake-city') return;
    if (data.type !== 'study-material-request' && data.type !== 'study-material-selection') return;
    const material = {
      assistant: safeText(data.assistant || ''),
      documentName: safeText(data.documentName || 'Study material'),
      format: safeText(data.format || 'document'),
      text: safeText(data.text),
    };
    let ok = false;
    try { ok = Boolean((await chrome.runtime.sendMessage({ type: 'store-study-material', material }))?.ok); } catch {}
    window.postMessage({ source: 'snake-city-bridge', type: 'study-material-receipt', requestId: data.requestId, ok }, location.origin);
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
    panel.innerHTML = '<strong>SnakeCity Study Material</strong><span></span><button type="button" data-sc-action="insert">Insert into prompt</button><small class="sc-bridge-status">Review before sending. SnakeCity never auto-submits.</small>';
    panel.querySelector('span').textContent = pending.documentName;
    Object.assign(panel.style, { position: 'fixed', zIndex: '2147483647', right: '18px', bottom: '18px', width: '250px', padding: '14px', borderRadius: '12px', background: '#173126', color: '#f2f8f3', boxShadow: '0 12px 40px rgba(0,0,0,.3)', font: '13px/1.4 system-ui, sans-serif', display: 'grid', gap: '8px' });
    const buttons = panel.querySelectorAll('button');
    buttons.forEach((button) => Object.assign(button.style, { border: '0', borderRadius: '7px', padding: '8px', background: '#bce8c9', color: '#173126', fontWeight: '700', cursor: 'pointer' }));
    panel.querySelector('span').style.color = '#bce8c9';
    panel.querySelector('small').style.color = '#c4d8ca';
    panel.querySelector('[data-sc-action="insert"]')?.addEventListener('click', insertMaterial);
    document.documentElement.appendChild(panel);
  };

  const loadPendingMaterial = async () => {
    if (!isAssistant) return false;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'get-study-material' });
      pending = result?.material || null;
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

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'study-material-updated' && isAssistant) void loadPendingMaterial();
  });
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
