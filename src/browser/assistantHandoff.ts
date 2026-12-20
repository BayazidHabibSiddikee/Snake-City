export const ASSISTANT_URLS: Record<string, string> = {
  ChatGPT: 'https://chatgpt.com/', Gemini: 'https://gemini.google.com/', Copilot: 'https://copilot.microsoft.com/',
};

export function requestAssistantHandoff(material: { assistant: string; documentName: string; format: string; text: string }): Promise<boolean> {
  return new Promise((resolve) => {
    const requestId = crypto.randomUUID();
    const finish = (ok: boolean) => {
      clearTimeout(timeout);
      window.removeEventListener('message', receive);
      resolve(ok);
    };
    const receive = (event: MessageEvent) => {
      if (event.source === window && event.origin === location.origin &&
          event.data?.source === 'snake-city-bridge' && event.data?.type === 'study-material-receipt' &&
          event.data?.requestId === requestId) finish(event.data.ok === true);
    };
    const timeout = setTimeout(() => finish(false), 1500);
    window.addEventListener('message', receive);
    window.postMessage({ ...material, source: 'snake-city', type: 'study-material-request', requestId }, location.origin);
  });
}
