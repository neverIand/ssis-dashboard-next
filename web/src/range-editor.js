import { presetHours, SelectionError, timestampTicks, validateSelection } from './selection.js';
import { calendarBound, defaultRangePreset, localCandidates, presetRange, projectTime, wholeDates } from './time-range.js';
import { mountClearButton } from './ui.js';
import { requireNodes } from './mount-parts.js';

export function mountRangeEditor(form, { metadata, listen, onChoose }) {
  const get = selector => form.querySelector(selector);
  const presets = [...form.querySelectorAll('[data-created-preset]')], include = get('#include-time');
  const notice = get('[data-time-notice]'), use = get('[data-use-range]');
  const fields = Object.fromEntries(['from', 'to'].map(key => [key, {
    date: get(`#${key}-date`), time: get(`#${key}-time`), exact: get(`#${key}`),
    occurrence: get(`#${key}-occurrence`), occurrenceLabel: get(`[data-occurrence-label="${key}"]`),
  }]));
  requireNodes('created range', include, notice, use, get('[data-custom-window]'), get('[data-time-fields]'),
    get('[data-time-help]'), ...Object.values(fields).flatMap(Object.values),
    ...Object.values(fields).flatMap(field => [0, 1].map(index => field.occurrence?.querySelector(`option[value="${index}"]`))),
    ...['from', 'to'].map(key => get(`[data-clear-exact="${key}"]`)));
  // A clear (×) button in each exact timestamp field; an emptied field means that bound uses the server default.
  for (const [key, field] of Object.entries(fields)) {
    field.clear = mountClearButton(get(`[data-clear-exact="${key}"]`), field.exact, listen);
  }
  let original = null, dirty = new Set(), mode = null, serverTime = () => null;
  const exact = new Set();
  const parses = value => { try { timestampTicks(value); return true; } catch { return false; } };
  const zone = metadata.display_timezone, maxHours = metadata.limits.max_range_hours;
  const span = metadata.limits.default_range_hours, hours = `${span} ${span === 1 ? 'hour' : 'hours'}`;
  // Today runs from local midnight to the server's time now, so whether it fits the maximum changes through the day.
  const todayProblem = (now = serverTime()) => {
    if (now === null) return '';
    try { presetRange('today', now, zone, maxHours); return ''; } catch (error) { return error.message; }
  };
  for (const button of presets) {
    const value = button.dataset.createdPreset;
    // Hide presets longer than the configured maximum instead of leaving dead buttons.
    button.hidden = button.disabled = (presetHours[value] ?? 0) > metadata.limits.max_range_hours;
    listen(button, 'click', () => {
      // The time Today was checked at is the time its first read uses, so the check and the read agree.
      const at = value === 'today' ? serverTime() : null;
      notice.textContent = value === 'today' ? todayProblem(at) : '';
      if (notice.textContent) return;
      mode = value;
      if (mode === 'custom') { show(); fields.from.date.focus(); }
      else choose({ created: mode, from: null, to: null }, at === null ? {} : { serverTime: at });
    });
  }
  function show() {
    get('[data-custom-window]').hidden = mode !== 'custom';
    use.hidden = mode !== 'custom';
    for (const button of presets) button.setAttribute('aria-pressed', String(button.dataset.createdPreset === mode));
    get('[data-time-fields]').hidden = !include.checked;
    get('[data-time-help]').textContent = (include.checked ? '' : 'Start and end dates included. ')
      + `A blank start means ${hours} before the end.`;
    for (const [key, field] of Object.entries(fields)) {
      field.time.disabled = !field.date.value;
      field.occurrenceLabel.hidden = true;
      if (exact.has(key)) continue;
      // An applied bound left untouched keeps its instant; at a repeated time it shows which occurrence it is.
      const kept = !dirty.has(key);
      if (!kept) field.exact.value = '';
      if (!field.date.value) continue;
      try {
        // Whole dates start at the day's first real instant, so only an entered time can be repeated.
        const candidates = include.checked ? localCandidates(field.date.value, field.time.value, zone) : [];
        field.occurrenceLabel.hidden = candidates.length < 2;
        if (candidates.length === 2) {
          for (let index = 0; index < 2; index += 1) {
            field.occurrence.querySelector(`option[value="${index}"]`).textContent =
              `${index ? 'Second' : 'First'} occurrence (${candidates[index].offset})`;
          }
          if (kept) {
            const second = timestampTicks(original[key]) / 10000000n;
            const index = candidates.findIndex(candidate => timestampTicks(candidate.value) / 10000000n === second);
            field.occurrence.value = index < 0 ? '' : String(index);
          }
        }
        if (!kept) {
          field.exact.value = calendarBound(field.date.value, field.time.value, zone,
            { end: key === 'to', includeTime: include.checked, occurrence: field.occurrence.value }) ?? '';
        }
      } catch { /* Incomplete dates/times are validated when the user uses the range. */ }
    }
    for (const field of Object.values(fields)) field.clear.sync();
  }
  // The fields that show an instant in the current form: any local time with times, and without them only a day's
  // start (an end date of 16 October is 17 October 00:00 with times). Null where the form cannot show it.
  const formOf = (key, value) => {
    if (include.checked) return projectTime(value, zone);
    const date = wholeDates({ from: null, to: null, [key]: value }, zone)?.[key];
    return date ? { date, time: '00:00:00' } : null;
  };
  listen(include, 'change', () => {
    // Each bound keeps its instant where the new form can show it: an applied bound left untouched, or a valid exact
    // timestamp, which stays exact. Exact text that does not parse stays as typed, to be refused on Use range. Other
    // bounds take their fields in the new meaning.
    const edited = new Set(), typed = new Set();
    for (const [key, field] of Object.entries(fields)) {
      field.occurrence.value = '';
      const value = exact.has(key) ? field.exact.value : dirty.has(key) ? null : original?.[key] ?? '';
      if (value === null) { edited.add(key); continue; }
      if (value === '' || !parses(value)) {
        if (exact.has(key)) { typed.add(key); edited.add(key); }
        continue;
      }
      const form = formOf(key, value);
      if (!form) { edited.add(key); continue; }
      field.date.value = form.date; field.time.value = form.time;
      if (exact.has(key)) { typed.add(key); edited.add(key); }
    }
    exact.clear(); for (const key of typed) exact.add(key);
    dirty = edited;
    notice.textContent = ''; show();
  });
  for (const [key, field] of Object.entries(fields)) {
    for (const control of [field.date, field.time]) listen(control, 'input', () => {
      exact.delete(key); dirty.add(key); field.occurrence.value = ''; notice.textContent = ''; show();
    });
    listen(field.occurrence, 'change', () => { dirty.add(key); show(); });
    listen(field.exact, 'input', () => {
      exact.add(key); dirty.add(key); notice.textContent = '';
      try {
        // Without times an end that falls at a day's start shows the inclusive date before it, as Use range reads it.
        const value = field.exact.value;
        const projected = value ? formOf(key, value) ?? projectTime(value, zone) : { date: '', time: '00:00:00' };
        field.date.value = projected.date; field.time.value = projected.time;
      } catch { /* Exact text is validated on Use range. */ }
      show();
    });
  }
  function choose(range, options = {}) {
    validateSelection({ ...original, ...range }, metadata);
    onChoose(range, options);
  }
  listen(use, 'click', () => {
    if (!original || mode !== 'custom') return;
    notice.textContent = '';
    try {
      const range = { created: null };
      for (const [key, field] of Object.entries(fields)) {
        if (exact.has(key)) range[key] = field.exact.value || null;
        else if (!dirty.has(key)) range[key] = original[key];
        else {
          if (field.date.validity?.badInput || (include.checked && field.time.validity?.badInput)) {
            throw new SelectionError('Complete the date and time.');
          }
          range[key] = calendarBound(field.date.value, field.time.value, zone,
            { end: key === 'to', includeTime: include.checked, occurrence: field.occurrence.value });
        }
      }
      if (!range.from && !range.to) throw new SelectionError('Choose at least one date.');
      const { from, to } = fields;
      if (!include.checked && !exact.size && from.date.value && to.date.value && to.date.value < from.date.value) {
        throw new SelectionError('Choose an end date on or after the start date.');
      }
      choose(range);
    } catch (error) {
      notice.textContent = error instanceof SelectionError ? error.message : 'The range could not be resolved. Try again.';
    }
  });
  return {
    open(selection, effectiveWindow = null, now = () => null) {
      serverTime = now;
      // An applied custom range keeps a blank bound blank (its server default follows the other bound); a preset or
      // the default window starts from the window it read.
      const custom = selection.from !== null || selection.to !== null;
      original = custom ? { ...selection }
        : { ...selection, from: effectiveWindow?.from ?? null, to: effectiveWindow?.to ?? null };
      dirty = new Set(); exact.clear();
      mode = selection.created ?? (custom ? 'custom' : defaultRangePreset(metadata.limits.default_range_hours));
      // A custom range of whole dates reopens as those dates, without times, as it was entered.
      const dates = custom ? wholeDates(original, zone) : null;
      include.checked = dates === null && (original.from !== null || original.to !== null);
      for (const [key, field] of Object.entries(fields)) {
        const projected = dates ? { date: dates[key] ?? '', time: '00:00:00' }
          : original[key] ? projectTime(original[key], zone) : { date: '', time: '00:00:00' };
        field.date.value = projected.date; field.time.value = projected.time;
        field.exact.value = original[key] ?? ''; field.occurrence.value = '';
      }
      // Hide Today while it is longer than the maximum; an applied Today that has grown too long says so.
      const problem = todayProblem(), today = presets.find(button => button.dataset.createdPreset === 'today');
      if (today) today.hidden = today.disabled = problem !== '';
      // The panel focuses its autofocus control when it opens: the first preset it shows.
      const first = presets.find(button => !button.hidden);
      for (const button of presets) button.autofocus = button === first;
      notice.textContent = mode === 'today' ? problem : ''; show();
    },
    cancel: () => { original = null; },
  };
}
