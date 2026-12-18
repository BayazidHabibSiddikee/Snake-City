const CHROME_WEB_STORE_HOSTS = new Set(['chromewebstore.google.com', 'chrome.google.com']);
const CHROME_EXTENSION_DOWNLOAD_HOSTS = new Set(['clients2.google.com', 'clients2.googleusercontent.com']);
const CHROME_EXTENSION_ID = /^[a-p]{32}$/;

function extractChromeWebStoreExtensionId(listingUrl) {
  if (typeof listingUrl !== 'string' || listingUrl.length > 2_048) return null;
  let parsed;
  try {
    parsed = new URL(listingUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || !CHROME_WEB_STORE_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  const parts = parsed.pathname.split('/').filter(Boolean);
  const id = parts.at(-1);
  const detailPath = parts[0] === 'detail' || (parts[0] === 'webstore' && parts[1] === 'detail');
  return detailPath && id && CHROME_EXTENSION_ID.test(id) ? id : null;
}

function buildChromeWebStoreDownloadUrl(extensionId) {
  if (!CHROME_EXTENSION_ID.test(extensionId)) throw new Error('Invalid Chrome extension id.');
  return `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=131.0.0.0&acceptformat=crx2,crx3&x=${encodeURIComponent(`id=${extensionId}&uc`)}`;
}

function trustedChromeExtensionDownloadUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && CHROME_EXTENSION_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase()) ? parsed : null;
  } catch {
    return null;
  }
}

module.exports = { buildChromeWebStoreDownloadUrl, extractChromeWebStoreExtensionId, trustedChromeExtensionDownloadUrl };
