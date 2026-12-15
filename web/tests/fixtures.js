export const requestId = '0123456789abcdef0123456789abcdef';
export const wireTime = '2026-10-17T16:00:00.1234567Z';

export function metadata() {
  return {
    app_version: '0.7.0 (alpha)', api_version: 'v1', display_timezone: 'Europe/London',
    capabilities: { events: false, values: false, override_values: false, change_stream: false },
    limits: {
      default_limit: 50, max_limit: 200, default_range_hours: 360, max_range_hours: 744,
      max_timeline_buckets: 1000, cursor_ttl_seconds: 1800, max_cursor_characters: 8192,
      max_text_characters: 16384, max_search_characters: 512,
    },
    execution_statuses: [{ code: 1, name: 'created' }, { code: 2, name: 'running' }],
    executable_results: [{ code: 0, name: 'success' }],
    logging_levels: [{ code: 0, name: 'none' }],
    event_kinds: ['all'], execution_sorts: ['execution_id', 'created_at'],
  };
}

export function envelope(data = metadata()) {
  return { data, meta: { request_id: requestId, generated_at: wireTime } };
}

export function jsonResponse(payload, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(payload), {
    status, headers: { 'Content-Type': 'application/json', 'X-Request-ID': requestId, ...headers },
  });
}

export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

export function installHistory(window, url) {
  window.location = new URL(url);
  const navigate = (state, href) => {
    window.history.state = structuredClone(state);
    window.location.href = new URL(href, window.location).href;
  };
  window.history = { state: null, pushes: [], replacements: [],
    pushState(state, _title, href) { navigate(state, href); this.pushes.push(href); },
    replaceState(state, _title, href) { navigate(state, href); this.replacements.push(href); } };
}

export function trackStorageWrites(window) {
  const writes = [];
  for (const name of ['localStorage', 'sessionStorage']) {
    window[name] = {
      getItem: () => null,
      setItem: (...args) => writes.push([name, 'setItem', ...args]),
      removeItem: key => writes.push([name, 'removeItem', key]),
      clear: () => writes.push([name, 'clear']),
    };
  }
  return writes;
}
