import { chromium } from '@playwright/test';
const b = await chromium.launch(); const pg = await b.newPage();
const ext = []; pg.on('request', r => { if (!r.url().startsWith('http://127.0.0.1:8799')) ext.push(r.url()); });
const csp = []; pg.on('console', m => console.log('CONSOLE', m.text())); pg.on('pageerror', e => console.log('PAGEERR', e.message)); pg.on('worker', w => console.log('WORKER', w.url()));
await pg.goto('http://127.0.0.1:8799/');
await pg.waitForSelector('#out[data-done]', { timeout: 20000 });
console.log(await pg.textContent('#out')); console.log('external', ext, 'csp', csp);
await b.close();
