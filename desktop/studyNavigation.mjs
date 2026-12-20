import { isAllowedDuringStudyMode, isAllowedStudyVideoFrame } from '../src/browser/studyModePolicy.mjs';

export function createStudyNavigation(browserSession) {
  const guests = new Map();
  let enabled = false;
  const allowed = (url) => {
    if (url === 'about:blank') return true;
    try {
      const parsed = new URL(url);
      return ['http:', 'https:'].includes(parsed.protocol) &&
        (!enabled || isAllowedDuringStudyMode(url));
    } catch { return false; }
  };
  browserSession.webRequest.onBeforeRequest((details, callback) => {
    const navigation = ['mainFrame', 'subFrame'].includes(details.resourceType);
    const approvedVideoFrame =
      details.resourceType === 'subFrame' &&
      isAllowedStudyVideoFrame(details.url, details.initiatorOrigin);
    callback({
      cancel: guests.has(details.webContentsId) && navigation && !allowed(details.url) && !approvedVideoFrame,
    });
  });
  return {
    allowed,
    attach(guest) {
      guests.set(guest.id, guest);
      const guard = (event, url) => {
        if (!allowed(event.url ?? url)) event.preventDefault();
      };
      guest.on('will-navigate', guard);
      guest.on('will-redirect', guard);
      guest.setWindowOpenHandler(({ url }) => {
        // Keep all browsing inside the managed viewport, including target=_blank.
        if (allowed(url)) void guest.loadURL(url).catch(() => {});
        return { action: 'deny' };
      });
      guest.once('destroyed', () => guests.delete(guest.id));
    },
    setEnabled(value) {
      if (typeof value !== 'boolean') throw new TypeError('Study mode must be a boolean.');
      enabled = value;
      for (const guest of guests.values()) {
        if (enabled && !allowed(guest.getURL())) {
          guest.stop();
          void guest.loadURL('about:blank').catch(() => {});
        }
      }
      return enabled;
    },
  };
}
