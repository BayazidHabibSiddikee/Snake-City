const STUDY_ASSISTANT_HOSTS = new Set([
  'chatgpt.com',
  'chat.openai.com',
  'gemini.google.com',
  'copilot.microsoft.com',
]);

const STUDY_LOCAL_ROUTES = new Set([
  'chrome://tools',
  'chrome://image-tools',
  'chrome://zip-tools',
  'chrome://pdf-tools',
  'chrome://pdf-reader',
  'chrome://doc-reader',
  'chrome://batch-converter',
  'chrome://session-report',
  'chrome://ocrianano',
]);

/**
 * Study Mode is deliberately deny-by-default. Local document tools and the
 * selected AI assistants remain available; general web browsing is blocked.
 */
export function isAllowedDuringStudyMode(raw) {
  const value = raw.trim().toLowerCase();
  if (value.startsWith('chrome://') || value.startsWith('serpent://')) {
    const localPath = value.replace(/^serpent:\/\//, 'chrome://').slice('chrome://'.length);
    const localRoute = `chrome://${localPath.split(/[/?#]/, 1)[0]}`;
    return STUDY_LOCAL_ROUTES.has(localRoute);
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;

  const host = url.hostname.toLowerCase();
  return STUDY_ASSISTANT_HOSTS.has(host);
}
