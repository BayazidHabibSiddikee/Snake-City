# SnakeCity Shield

SnakeCity Shield is the bundled Manifest V3 ad/tracker blocker for the native
Chromium desktop shell. It uses Chrome's declarative network rules, so pages do
not receive a script that can read their content and there is no remote filter
list or telemetry service.

The rules intentionally target a small, reviewable set of common advertising and
tracking domains. It is not a promise that every advertisement or tracker on
the web will be blocked. Users can disable or remove the extension from the
desktop browser's extension manager.

The PWA/Android WebView build cannot install arbitrary Chromium extensions; its
browser fallback continues to use the server proxy and explicit media controls.
