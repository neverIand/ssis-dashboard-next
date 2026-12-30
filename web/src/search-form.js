import { showReset } from './filter-picker.js';
import { requireNodes } from './mount-parts.js';

// The filters of a section table's toolbar: a list of choices (the control `key`), which applies at once, and a search,
// which waits for its button or Enter. `choices` are pairs of value and label, the first of them for all rows; `query`
// checks a query, `apply` sends one, and `clear` is what Reset lifts besides.
export function mountSearchForm(view, { key, choices, query, apply, refusal, clear = {}, enabled = true }) {
  const { controls, notice, element, listen } = view, { q, reset } = controls, choice = controls[key], form = view.get('filters');
  requireNodes('filters', form);
  const [every] = choices[0];
  let applied = null, link;
  choice.replaceChildren(...choices.map(([value, label]) => {
    const option = element('option', label);
    option.value = value ?? '';
    return option;
  }));
  const show = value => { choice.value = value ?? ''; };
  const chosen = () => choice.value === '' ? null : choice.value;
  const showDraft = () => { controls.apply.className = q.value !== (applied?.q ?? '') ? 'button-primary' : ''; };
  q.value = '';
  show(every);
  listen(q, 'input', showDraft);
  listen(form, 'submit', event => {
    event.preventDefault();
    if (!view.state?.open || !enabled) return;
    try {
      const next = query({ ...view.state.query, q: q.value });
      // The same text again, an empty field without a search included, changes nothing, unless its read failed.
      if (next.q === view.state.query.q && view.state.error === null) notice.textContent = view.state.notice;
      else apply(next);
    } catch { notice.textContent = refusal; }
  });
  listen(choice, 'change', () => {
    if (!view.state?.open || !enabled) return;
    try { apply(query({ ...view.state.query, [key]: chosen() })); } catch { show(view.state.query[key]); }
  });
  listen(reset, 'click', () => {
    show(every);
    q.value = '';
    apply({ [key]: every, q: null, ...clear });
  });
  return {
    disabled: [choice, q, controls.apply, reset],
    render(state) {
      show(state.query[key]);
      // Text that was typed and not applied stays until the search changes, or a link brings another one.
      if (!applied || applied.q !== state.query.q || state.link !== link) q.value = state.query.q ?? '';
      applied = state.query;
      link = state.link;
      showReset(reset, choice, applied[key] !== every || applied.q !== null || Object.keys(clear).some(name => applied[name] !== null));
      showDraft();
    },
    clear() { q.value = ''; },
    dispose() { applied = null; },
  };
}
