const STUDY_ASSISTANT_HOSTS = new Set([
  'chatgpt.com',
  'chat.openai.com',
  'gemini.google.com',
  'copilot.microsoft.com',
]);

const STUDY_LEARNING_HOSTS = new Set(['khanacademy.org', 'www.khanacademy.org']);
const STUDY_VIDEO_FRAME_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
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
  return STUDY_ASSISTANT_HOSTS.has(host) || STUDY_LEARNING_HOSTS.has(host);
}

/** Allow only embedded video-player frames requested by Khan Academy pages. */
export function isAllowedStudyVideoFrame(rawUrl, initiatorOrigin) {
  let target;
  let initiator;
  try {
    target = new URL(rawUrl);
    initiator = new URL(initiatorOrigin);
  } catch {
    return false;
  }
  return (
    target.protocol === 'https:' &&
    STUDY_VIDEO_FRAME_HOSTS.has(target.hostname.toLowerCase()) &&
    /^\/embed\/[a-zA-Z0-9_-]{11}\/?$/.test(target.pathname) &&
    !target.searchParams.has('list') &&
    !target.searchParams.has('listType') &&
    initiator.protocol === 'https:' &&
    STUDY_LEARNING_HOSTS.has(initiator.hostname.toLowerCase())
  );
}

/** Restrict child frames inside proxied Khan Academy pages on web/PWA builds. */
export function getStudyPageFrameDirective(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' || !STUDY_LEARNING_HOSTS.has(url.hostname.toLowerCase())) return '';
    return 'frame-src https://www.youtube.com/embed/ https://www.youtube-nocookie.com/embed/;';
  } catch {
    return '';
  }
}
