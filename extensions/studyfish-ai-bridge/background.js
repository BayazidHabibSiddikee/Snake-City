const assistantHosts = { ChatGPT: ['chatgpt.com', 'chat.openai.com'], Gemini: ['gemini.google.com'], Copilot: ['copilot.microsoft.com'] };
let pending = null;
const sessionStore = chrome.storage?.session;

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  void (async () => {
    const url = new URL(sender.url || 'about:blank');
    if (message?.type === 'store-study-material') {
      if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/') return respond({ ok: false });
      const material = message.material;
      if (!assistantHosts[material?.assistant] || typeof material.text !== 'string' || !material.text.trim()) return respond({ ok: false });
      pending = {
        assistant: material.assistant,
        documentName: String(material.documentName || 'Study material').slice(0, 300),
        text: material.text.slice(0, 120000),
        expiresAt: Date.now() + 10 * 60 * 1000,
      };
      // Chrome can preserve this across worker suspension. Electron uses memory
      // only; losing a suspended worker requires an explicit retry from the reader.
      if (sessionStore) await sessionStore.set({ snakeCityPendingMaterial: pending });
      return respond({ ok: true });
    }
    if (message?.type === 'get-study-material') {
      if (!pending && sessionStore) pending = (await sessionStore.get('snakeCityPendingMaterial')).snakeCityPendingMaterial;
      const allowed = url.protocol === 'https:' && pending?.expiresAt > Date.now() && assistantHosts[pending.assistant]?.includes(url.hostname);
      return respond({ material: allowed ? pending : null });
    }
    respond({ ok: false });
  })().catch(() => respond({ ok: false }));
  return true;
});
