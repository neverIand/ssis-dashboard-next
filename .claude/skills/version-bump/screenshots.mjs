// README screenshots of the Overview and an execution's Tree tab, light and dark, from the synthetic preview
// (preview.py): 1280 px wide, scrollbars hidden, prefers-color-scheme and reduced motion emulated over the Chrome DevTools
// Protocol (Chrome's --force-dark-mode does not change prefers-color-scheme in headless screenshots). Fails unless the
// header shows dashboard/version.py's version, the page's data loads, nothing overflows sideways and no script or console
// error occurs, from load until all tabs are closed. Every step has a deadline. On every exit path, Ctrl+C and
// termination signals included, the preview and Chrome (whole process trees) are stopped, and the run fails unless no
// Chrome process with the run's profile remains, the preview's port is closed and the profile is removed.
//   node .claude/skills/version-bump/screenshots.mjs OUTDIR [--python PATH] [--chrome PATH] [--cancel-after MS]
// Writes OUTDIR/{overview,tree}-{light,dark}.png only when all pass; copying them to docs/images is left to the caller.
// --cancel-after raises SIGINT in the script after MS milliseconds, to test cancellation.
import { spawn, spawnSync } from 'node:child_process';
import { connect } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../../..');
const args = process.argv.slice(2), option = (name, fallback) => {
  const at = args.indexOf(name);
  return at < 0 ? fallback : args.splice(at, 2)[1];
};
const python = option('--python', resolve(root, '.local/venv314/Scripts/python.exe'));
const chrome = option('--chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const cancelAfter = Number(option('--cancel-after', 0));
const out = args[0] && resolve(args[0]);
if (!out || args.length !== 1) throw new Error('usage: node screenshots.mjs OUTDIR [--python PATH] [--chrome PATH] [--cancel-after MS]');
const version = (await readFile(resolve(root, 'dashboard/version.py'), 'utf8')).match(/^APP_VERSION = '([^']+)'\r?$/m)?.[1];
if (!version) throw new Error('dashboard/version.py has no APP_VERSION.');
await mkdir(out, { recursive: true });

const deadline = (promise, ms, what) => {
  let timer;
  const expired = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`${what}: no answer in ${ms} ms`)), ms); });
  return Promise.race([promise, expired])
    .finally(() => clearTimeout(timer));
};

// A started process: its output tail, a promise settled on exit or launch failure, and a bounded tree stop.
const processes = [], acquiring = new Set();
let closing = false;
// Starts an acquisition unless cleanup has begun, and tracks it (its result is recorded inside the promise), so
// cleanup can wait for it.
const acquire = begin => {
  if (closing) return Promise.reject(new Error('Cancelled before acquiring a resource'));
  const promise = begin();
  acquiring.add(promise);
  return promise.finally(() => acquiring.delete(promise));
};
function start(file, argv, options) {
  if (closing) throw new Error('Cancelled before starting ' + file);
  const child = spawn(file, argv, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...options });
  const owned = { child, log: '', failure: null, exited: false, onLine: null };
  owned.done = new Promise(settle => {
    child.once('error', error => { owned.failure = error; owned.exited = true; settle(); });
    child.once('exit', () => { owned.exited = true; settle(); });
  });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
    owned.log = (owned.log + chunk).slice(-3000);
    owned.onLine?.(owned.log);
  });
  processes.push(owned);
  return owned;
}
// taskkill can fail for part of a tree that is already exiting; that only matters if the process itself stays. Its
// descendants are checked afterwards (Chrome's by profile, the preview's by its port).
async function stop(owned) {
  let killed = '';
  if (!owned.exited && owned.child.pid) {
    if (process.platform === 'win32') {
      const result = spawnSync('taskkill', ['/PID', String(owned.child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
      if (result.error || result.status !== 0) killed = ` (taskkill: ${result.error?.message ?? String(result.stderr).trim()})`;
    } else owned.child.kill('SIGKILL');
  }
  await deadline(owned.done, 10000, `stopping ${owned.child.spawnfile}${killed}`).catch(error => {
    // Let Node exit anyway; the caller reports the process as still running.
    for (const stream of [owned.child.stdout, owned.child.stderr]) stream?.destroy();
    owned.child.unref();
    throw error;
  });
}
// Chrome's helper processes carry the profile path on their command line, even when the parent has gone (the query's
// own PowerShell, which carries it too, is left out).
function chromeLeftovers(directory) {
  if (process.platform !== 'win32') return [];
  const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and `
    + `$_.CommandLine.Contains('${directory.replaceAll("'", "''")}') } | ForEach-Object { $_.ProcessId }`],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (result.error || result.status !== 0) throw new Error(`could not list processes: ${result.error?.message ?? result.stderr}`);
  return result.stdout.split(/\s+/).filter(Boolean).map(Number);
}
// 'refused' is the only answer that shows the port closed.
const probePort = port => new Promise(done => {
  const socket = connect({ host: '127.0.0.1', port, timeout: 2000 });
  const finish = value => { socket.destroy(); done(value); };
  socket.once('connect', () => finish('open')).once('timeout', () => finish('no answer'))
    .once('error', error => finish(error.code === 'ECONNREFUSED' ? 'refused' : error.code));
});

let socket, profile, port, failure;
let cleaning;
// Stops everything this run started and reports what could not be confirmed; safe to call more than once.
const cleanup = () => cleaning ??= (async () => {
  const problems = [];
  closing = true;
  await deadline(Promise.allSettled([...acquiring]), 15000, 'pending start').catch(error => problems.push(error.message));
  socket?.close();
  for (const owned of processes) await stop(owned).catch(error => problems.push(error.message));
  if (profile) {
    try {
      const left = chromeLeftovers(profile);
      for (const pid of left) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
      const still = left.length ? chromeLeftovers(profile) : [];
      if (still.length) problems.push(`Chrome processes still running: ${still.join(', ')}`);
      else if (left.length) problems.push(`Chrome processes outlived Chrome (now stopped): ${left.join(', ')}`);
    } catch (error) { problems.push(error.message); }
  }
  const portState = port && await probePort(port);
  if (port && portState !== 'refused') problems.push(`the preview's port ${port} is not confirmed closed (${portState})`);
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    .catch(error => problems.push(`profile not removed: ${error.message}`));
  return problems;
})();
let cancelled = null;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.once(signal, async () => {
  cancelled = signal;
  const problems = await cleanup();
  for (const problem of problems) console.error(problem);
  console.error(`Cancelled by ${signal}; ${problems.length ? 'cleanup incomplete' : 'everything started was stopped'}.`);
  process.exit(130);
});
if (cancelAfter > 0) setTimeout(() => process.emit('SIGINT'), cancelAfter).unref();
const alive = owned => {
  if (owned.failure) throw new Error(`${owned.child.spawnfile} could not start: ${owned.failure.message}`);
  if (owned.exited) throw new Error(`${owned.child.spawnfile} exited early.\n${owned.log}`);
};

try {
  // The preview binds a free port itself and reports it, so no other process can take it in between.
  const server = start(python, ['-B', resolve(here, 'preview.py')], { cwd: root });
  port = await deadline(new Promise((done, fail) => {
    server.onLine = log => { const match = log.match(/^listening (\d+)\r?$/m); if (match) done(Number(match[1])); };
    server.done.then(() => fail(new Error(`The preview did not start.\n${server.log}`)));
  }), 30000, 'preview start');
  const url = `http://127.0.0.1:${port}/app/`;
  const page = await deadline(fetch(url, { signal: AbortSignal.timeout(10000) }).then(async response => {
    await response.arrayBuffer();
    return response.ok;
  }), 12000, 'preview request');
  if (!page) throw new Error(`The preview did not serve ${url}.`);

  // A fresh profile per run, so no stale DevToolsActivePort can be read.
  await acquire(() => mkdtemp(resolve(out, 'chrome-profile-')).then(directory => { profile = directory; }));
  const browser = start(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--disable-default-apps', 'about:blank']);
  let endpoint;
  for (let i = 0; !endpoint; i++) {
    alive(browser);
    if (i === 150) throw new Error(`Chrome did not open its debugging port.\n${browser.log}`);
    const text = await readFile(resolve(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    const match = text.match(/^(\d+)\r?\n(\/devtools\/browser\/[\w-]+)\s*$/);
    if (match) endpoint = `ws://127.0.0.1:${match[1]}${match[2]}`; else await sleep(100);
  }

  if (closing) throw new Error('Cancelled');
  socket = new WebSocket(endpoint);
  let sequence = 0, closed = null;
  const pending = new Map(), problems = [];
  const failAll = error => { closed = error; for (const request of pending.values()) request.fail(error); pending.clear(); };
  await deadline(new Promise((done, fail) => {
    socket.addEventListener('open', done, { once: true });
    socket.addEventListener('error', () => fail(new Error('The DevTools socket failed.')), { once: true });
  }), 10000, 'DevTools connection');
  socket.addEventListener('close', () => failAll(new Error('The DevTools socket closed.')));
  socket.addEventListener('error', () => failAll(new Error('The DevTools socket failed.')));
  browser.done.then(() => failAll(new Error('Chrome exited.')));
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data), request = pending.get(message.id);
    if (request) {
      pending.delete(message.id);
      if (message.error) request.fail(new Error(`${request.method}: ${message.error.message}`)); else request.done(message.result);
    } else if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails;
      problems.push(`script error: ${details.exception?.description ?? details.text}`);
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      problems.push(`console error: ${message.params.args.map(arg => arg.value ?? arg.description).join(' ')}`);
    } else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      problems.push(`browser error: ${message.params.entry.text} ${message.params.entry.url ?? ''}`.trim());
    }
  });
  const call = (method, params = {}, sessionId) => {
    if (closed) return Promise.reject(closed);
    const id = ++sequence;
    return deadline(new Promise((done, fail) => {
      pending.set(id, { method, done, fail });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    }), 15000, method).finally(() => pending.delete(id));
  };

  // Each page: its state as read in the page, when that state is loaded, complete and idle, and what the log says of it.
  const pages = [{
    name: 'overview', url, height: 800,
    read: `({ status: document.querySelector('[data-executions-status]')?.textContent ?? '',
      rows: document.querySelectorAll('[data-execution-table] tbody tr[data-execution-id]').length,
      busy: [document.querySelector('[data-execution-table]')?.getAttribute('aria-busy'),
        document.querySelector('[data-summary]')?.getAttribute('aria-busy'),
        document.querySelector('[data-overview-refresh]')?.getAttribute('data-refreshing'),
        document.querySelector('[data-overview-refresh]')?.getAttribute('aria-disabled')].join(),
      counts: [...document.querySelectorAll('[data-count]')].map(node => node.getAttribute('data-empty')).join(),
      timelineOpen: document.querySelector('[data-timeline-panel]')?.hidden === false })`,
    // Execution rows with the plain "Page N · M rows" status (a stale page, a failed summary or loading add text to it),
    // the table, counts and refresh not busy, all five counts shown, and the timeline closed.
    ready: state => state.rows > 0 && /^Page [\d,.\u00a0\u202f]+ · [\d,.\u00a0\u202f]+ rows?$/.test(state.status)
      && state.busy === 'false,false,false,false' && state.counts === 'false,false,false,false,false' && !state.timelineOpen,
  }, {
    name: 'tree', url: `${url}executions/47999#tree`, height: 980, // TREE_ID in preview.py; the whole diagram fits
    // Loops start closed: reading opens the one loop, which then shows its dial at the failed iteration.
    read: `(() => {
      const panel = document.querySelector('[data-tree-panel]'), scroll = panel?.querySelector('[data-tree-scroll]');
      const rows = [...panel?.querySelectorAll('[data-tree-row]') ?? []], name = row => row.querySelector('.tree-label').textContent;
      const loop = rows.find(row => name(row) === 'Load each day'), frame = scroll?.getBoundingClientRect();
      if (loop?.getAttribute('aria-expanded') === 'false') loop.querySelector('.tree-toggle').click();
      return { status: panel?.querySelector('[data-tree-status]')?.textContent ?? '',
        shown: panel?.hidden === false, whole: panel?.querySelector('[data-tree-partial]')?.hidden,
        busy: [document.querySelector('[data-execution-detail]')?.getAttribute('aria-busy'), scroll?.getAttribute('aria-busy')].join(),
        steps: rows.map(row => name(row) + '=' + row.querySelector('.tree-result').dataset.result).join(', '),
        loop: loop?.querySelector('.tree-toggle').textContent, dial: panel?.querySelector('.dial-readout')?.textContent,
        fits: Boolean(frame) && scroll.scrollWidth <= scroll.clientWidth && scroll.scrollHeight <= scroll.clientHeight
          && frame.top >= 0 && frame.left >= 0 && frame.bottom <= innerHeight && frame.right <= innerWidth };
    })()`,
    // Exactly what preview.py records, all of it in view: the plain row count (loading, a failure or missing package starts
    // add text to it), no note on partial data, every step with its result (0 success, 1 failure), and the loop with its
    // dial at the one failed iteration.
    ready: state => state.shown && state.status === '61 rows' && state.whole && state.busy === 'false,false' && state.fits
      && state.loop === '24 iterations · 1 failed' && state.dial === '17of 24' && state.steps === 'Master.dtsx=1, '
        + 'Truncate staging=0, Run LoadJournals=0, Load each day=1, Extract rates=0, Update balances=1, Run PostBalances=0, '
        + 'LoadJournals.dtsx=0, Extract journals=0, Look up accounts=0, Merge into ledger=0, '
        + 'PostBalances.dtsx=0, Lock period=0, Post balances=0, Refresh reports=0',
  }];
  const shots = [];
  for (const { name, url: address, height, read: expression, ready } of pages) for (const scheme of ['light', 'dark']) {
    const shot = `${name}-${scheme}`;
    const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
    const tab = (method, params) => call(method, params, sessionId);
    await tab('Runtime.enable');
    await tab('Log.enable');
    await tab('Emulation.setDeviceMetricsOverride', { width: 1280, height, deviceScaleFactor: 1, mobile: false });
    await tab('Emulation.setScrollbarsHidden', { hidden: true });
    await tab('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme },
      { name: 'prefers-reduced-motion', value: 'reduce' }] });
    await tab('Page.navigate', { url: address });
    const read = async () => (await tab('Runtime.evaluate', { returnByValue: true, expression: `({ ...${expression},
      brand: document.querySelector('.brand')?.textContent.replace(/\\s+/g, ' ').trim() ?? '',
      dark: matchMedia('(prefers-color-scheme: dark)').matches,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth })` })).result.value;
    let state;
    for (const until = Date.now() + 15000; ;) {
      state = await read();
      if (state && ready(state)) break; // no value while the new document is not there yet
      if (Date.now() > until) throw new Error(`${shot}: the page did not settle within 15 s (${JSON.stringify(state)}) ${problems}`);
      await sleep(200);
    }
    await sleep(800); // fonts and the last paint after the data arrives
    state = await read();
    const failed = [
      !state.brand.includes(`v${version}`) && `header shows "${state.brand}", not v${version}`,
      !ready(state) && `not settled after the wait (${JSON.stringify(state)})`,
      state.dark !== (scheme === 'dark') && 'colour scheme not applied',
      state.overflow > 0 && `page overflows sideways by ${state.overflow} px`,
      ...problems.splice(0),
    ].filter(Boolean);
    if (failed.length) throw new Error(`${shot}: ${failed.join('; ')}`);
    const { data } = await tab('Page.captureScreenshot', { format: 'png' });
    await sleep(300);
    await call('Target.closeTarget', { targetId });
    if (problems.length) throw new Error(`${shot}, after the capture: ${problems.join('; ')}`);
    shots.push([shot, Buffer.from(data, 'base64'), `${state.brand} | ${state.status}`]);
  }
  // A late error from the last tab still fails the run.
  await sleep(500);
  if (problems.length) throw new Error(`after closing the tabs: ${problems.join('; ')}`);
  // Written only once all pictures passed, so a failed run leaves no picture to copy.
  for (const [shot, png, summary] of shots) {
    if (closing) throw new Error('Cancelled');
    await writeFile(resolve(out, `${shot}.png`), png);
    console.log(`${shot}: ${summary} -> ${resolve(out, `${shot}.png`)}`);
  }
} catch (error) {
  failure = error;
} finally {
  const problems = await cleanup();
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
}
if (failure) {
  console.error(failure.message);
  process.exitCode = 1;
}
process.exit(cancelled ? 130 : process.exitCode ?? 0); // nothing may keep Node alive after cleanup
