import { formatId } from './display.js';

// The field in the header that opens an execution by its ID. It needs no settings, so it works while they fail as well;
// the page of the execution says when there is none, or none that the reader may see.
export function mountOpenExecution(root, { open = href => root.ownerDocument.defaultView.location.assign(href) } = {}) {
  const form = root.querySelector('[data-open-execution]'), field = form?.querySelector('input');
  if (!field) return () => {};
  const submit = event => {
    event.preventDefault();
    // The page shows an ID with a #, which a copy may bring along.
    const id = field.value.trim().replace(/^#/, '');
    if (id === '') { field.focus(); return; }
    try { formatId(id); } catch {
      field.setCustomValidity('Enter an execution ID, a whole number such as 1234.');
      field.reportValidity();
      return;
    }
    open(form.dataset.openExecution + id);
  };
  const typed = () => field.setCustomValidity('');
  form.addEventListener('submit', submit);
  field.addEventListener('input', typed);
  return () => {
    form.removeEventListener('submit', submit);
    field.removeEventListener('input', typed);
  };
}
