fetch('https://example.com/', { mode: 'no-cors', cache: 'no-store' }).then(() => postMessage('LOADED'), (e) => postMessage('blocked:' + e.message));
