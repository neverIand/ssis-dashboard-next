import { mountStepEventsButton } from './step-events.js';
import { resultKey, resultText } from './result-mark.js';

// What the views of the recorded steps say in full about the selected one, with the way to its events.
export function mountRecordedDetails(document, { details, metadata, display, open, leave }) {
  const element = tag => document.createElement(tag);
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const fields = Object.fromEntries(['Step', 'Result', 'Started', 'Ended', 'Duration', 'ID', 'Path'].map(label => {
    const group = element('div'), term = element('dt'), value = element('dd');
    term.textContent = label;
    group.append(term, value);
    return [label, { group, term, value }];
  }));
  const badge = element('span'), list = element('dl'), outcome = element('span');
  badge.className = 'result-badge';
  fields.Path.group.className = 'tree-path';
  list.append(...Object.values(fields).map(field => field.group));
  fields.Result.value.append(outcome);
  const events = mountStepEventsButton(document, { metadata, open, leave });
  details.replaceChildren(list, events.node);
  return {
    list,
    // `step` is null without a selection. `seen` is the one row it may show as its own, or null; `result` is said without one.
    show(step, tree, execution) {
      const seen = step?.seen ?? null, start = seen !== null && tree.isStart(seen), dash = step ? '—' : '';
      text(fields.Step.value, step ? step.name : '');
      if (seen === null) text(outcome, step?.result ?? dash);
      else {
        badge.dataset.result = resultKey(tree, seen);
        text(badge, resultText(tree, seen));
        outcome.replaceChildren(badge);
      }
      for (const [label, key] of [['Started', 'started_at'], ['Ended', 'ended_at']]) {
        text(fields[label].value, seen === null ? dash : display.tableTimestamp(seen[key], execution.started_at));
      }
      text(fields.Duration.value, seen === null ? dash : display.duration(seen.duration_seconds));
      text(fields.ID.term, start ? 'Event ID' : 'Statistics ID');
      text(fields.ID.value, seen === null ? dash : start ? seen.observation_id : seen.statistics_id);
      text(fields.Path.value, step ? (seen === null ? step.path : seen.execution_path) ?? '—' : '');
      events.show(step?.path ?? null, step?.failed);
    },
    dispose() { events.dispose(); details.replaceChildren(); },
  };
}
