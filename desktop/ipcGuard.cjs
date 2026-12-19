function isTrustedDesktopSender(event, trustedContents, appUrl) {
  try {
    const frame = event.senderFrame;
    const expected = new URL(appUrl);
    return Boolean(
      trustedContents && !trustedContents.isDestroyed() &&
      event.sender === trustedContents && frame && !frame.detached &&
      frame === trustedContents.mainFrame &&
      ['http:', 'https:'].includes(expected.protocol) &&
      frame.origin === expected.origin &&
      new URL(frame.url).pathname === expected.pathname
    );
  } catch {
    return false;
  }
}

module.exports = { isTrustedDesktopSender };
