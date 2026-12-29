// Test-only preload. Every upstream fetch is simulated; no external request
// leaves the child process. Literal public address skips DNS in the fixture.
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname !== '93.184.216.34') throw new Error('Unexpected fixture destination');
  console.log('RELAY_FIXTURE ' + url.pathname);
  if (url.pathname.startsWith('/hold')) {
    await new Promise((resolve, reject) => {
      if (init.signal.aborted) return reject(init.signal.reason);
      init.signal.addEventListener('abort', () => reject(init.signal.reason), {once:true});
    });
  }
  if (url.pathname === '/oversize') return new Response('a'.repeat(750001), {headers:{'content-type':'text/html'}});
  if (url.pathname === '/framed') return new Response('<h1>not for embedding</h1>', {headers:{'content-type':'text/html','x-frame-options':'DENY'}});
  if (url.pathname === '/ancestors') return new Response('<h1>not for embedding</h1>', {headers:{'content-type':'text/html','content-security-policy':"frame-ancestors 'none'"}});
  if (url.pathname === '/media') return new Response(new Uint8Array([1,2,3]), {headers:{'content-type':'audio/wav'}});
  return new Response('<html><head><title>Fixture</title><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"></head><body>Local test</body></html>', {headers:{'content-type':'text/html','content-security-policy':"script-src 'none'"}});
};
