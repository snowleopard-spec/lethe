import './ui/styles.css';
import { App } from './ui/app';
import { log } from './log';

log('start', { version: __LETHE_VERSION__, width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio });

new App(document.getElementById('app')!).mount();

// SPEC_B B6.3: debug-only network probe. `import.meta.env.MODE` is a build-time
// constant, so a normal build drops this branch and the probe module entirely.
if (import.meta.env.MODE === 'probe') void import('./probe/probe').then((p) => p.runProbe());
