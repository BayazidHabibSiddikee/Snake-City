const STUDY_ASSISTANT_HOSTS = new Set([
  'chatgpt.com',
  'chat.openai.com',
  'gemini.google.com',
  'copilot.microsoft.com',
]);

const EDUCATIONAL_HOSTS = [
  'khanacademy.org',
  'ocw.mit.edu',
  'openstax.org',
  'edx.org',
  'coursera.org',
  'education.nationalgeographic.org',
  'phet.colorado.edu',
] as const;

/**
 * Study Mode is deliberately deny-by-default. AI assistants and curated
 * educational platforms remain available, while arbitrary browsing and video
 * feeds are not treated as educational merely because they contain a video.
 */
export function isAllowedDuringStudyMode(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  if (value.startsWith('chrome://') || value.startsWith('serpent://')) return true;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;

  const host = url.hostname.toLowerCase();
  if (STUDY_ASSISTANT_HOSTS.has(host)) return true;

  const isEducationalHost = EDUCATIONAL_HOSTS.some(
    (allowedHost) => host === allowedHost || host.endsWith(`.${allowedHost}`),
  );
  if (!isEducationalHost) return false;

  // Disallow paths that are known entertainment/feed surfaces even on an
  // otherwise educational host. The allowlist above intentionally excludes
  // generic video hosts because automatic topic classification is unreliable.
  return !['/shorts', '/reels', '/live', '/feed'].some(
    (blockedPath) => url.pathname === blockedPath || url.pathname.startsWith(`${blockedPath}/`),
  );
}
