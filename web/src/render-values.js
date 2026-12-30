import { formatBoolean, formatCode, formatId } from './display.js';
import { clippedText } from './observation-page.js';
import { mountSectionTable } from './section-table.js';
import { requireNodes } from './mount-parts.js';
import { mountFilterPicker, showReset } from './filter-picker.js';
import { parameterScopes, parameterTypeNames, valueSorts } from './values.js';

const typeFamilies = {
  String: 'text', Byte: 'integer', SByte: 'integer', Int16: 'integer', Int32: 'integer', Int64: 'integer',
  UInt32: 'integer', UInt64: 'integer', Decimal: 'decimal', Double: 'decimal', Single: 'decimal',
  Boolean: 'boolean', DateTime: 'datetime'
};
export const parameterTypeFamily = type => Object.hasOwn(typeFamilies, type) ? typeFamilies[type] : 'other';

const titleCase = name => name[0].toUpperCase() + name.slice(1);
// The Custom filter's choices: every box ticked selects nothing, which includes unknown scopes and types.
const filterParts = { scope: parameterScopes, sql_type: parameterTypeNames };

function mountValueTable(root, { metadata, actions }, resource) {
  const parameter = resource === 'parameters', identity = parameter ? 'execution_parameter_id' : 'property_id';
  const valueColumn = parameter ? 3 : 1, enabled = metadata.capabilities.values;
  // The Custom popover may hold its draft for a header's order (filter-picker.js).
  let picker = null;
  const ordered = { ...actions, order: changes => picker ? picker.order(changes, actions.order) : actions.order(changes) };
  return mountSectionTable(root, { metadata, actions: ordered }, {
    resource,
    columns: parameter ? 5 : 3,
    identity,
    enabled,
    capability: true,
    controlNames: ['toggle', 'retry', 'previous', 'next', 'latest', 'limit', 'scroll', ...(parameter ? ['custom', 'apply', 'reset'] : [])],
    sorts: valueSorts[resource]
  }, view => {
    const { get, rows, element, text, display, controls } = view;
    if (!parameter) requireNodes('override policy', get('policy'));
    const onPress = (button, changes) => view.listen(button, 'click', () => {
      if (!view.state?.open || !picker.preset(button)) return;
      // The press may not have focused the button (Safari), and a refused Custom choice no longer applies.
      button.focus({ preventScroll: true });
      view.notice.textContent = '';
      if (Object.keys(changes).some(key => changes[key] !== view.state.query[key])) actions.filter(changes);
    });
    const presets = parameter ? [undefined, ...parameterScopes].map(scope => {
      const key = `scope-${scope ?? 'all'}`, button = get(key);
      controls[key] = button;
      onPress(button, { scope });
      return { scope, button };
    }) : [];
    if (parameter) onPress(controls.reset, { scope: undefined, sql_type: undefined });
    // Scope and type checkboxes, and All / None for the types.
    const choices = { scope: new Map(), sql_type: new Map() };
    const refusal = 'Choose at least one scope and one type.';
    let restore = () => {}, shownFilter = null;
    if (parameter) {
      const popover = get('filter-options'), form = get('filters'), all = get('types-all'), none = get('types-none');
      requireNodes('parameter filter', popover, form, get('scope-choices'), get('type-choices'), all, none);
      // The boxes are made here, so they go with the mount, even one that fails later.
      view.own(() => { get('scope-choices').replaceChildren(); get('type-choices').replaceChildren(); });
      for (const [key, names] of Object.entries(filterParts)) {
        for (const name of names) {
          const label = element('label', undefined, 'check-label'), input = element('input');
          input.type = 'checkbox';
          input.value = name;
          input.autofocus = key === 'scope' && choices.scope.size === 0;
          label.append(input, element('span', key === 'scope' ? titleCase(name) : name));
          get(key === 'scope' ? 'scope-choices' : 'type-choices').append(label);
          choices[key].set(name, input);
        }
      }
      for (const [button, checked] of [[all, true], [none, false]]) {
        view.listen(button, 'click', () => { for (const input of choices.sql_type.values()) input.checked = checked; });
      }
      const applied = () => view.state?.query ?? {};
      restore = () => {
        for (const [key, inputs] of Object.entries(choices)) {
          const chosen = applied()[key]?.split(',');
          for (const [name, input] of inputs) input.checked = chosen?.includes(name) ?? true;
        }
      };
      picker = view.own(mountFilterPicker(view, {
        popover, trigger: controls.custom, form, presets: [...presets.map(item => item.button), controls.reset],
        filterKeys: Object.keys(filterParts),
        sortHeader: target => valueSorts.parameters.some(item => get(`header-${item.key}`)?.contains(target)),
        draft() {
          const changes = {};
          for (const [key, inputs] of Object.entries(choices)) {
            const chosen = [...inputs].filter(([, input]) => input.checked).map(([name]) => name);
            if (!chosen.length) return null;
            changes[key] = chosen.length === inputs.size ? undefined : chosen.join(',');
          }
          return changes;
        },
        restore,
        changed: changes => Object.keys(changes).some(key => changes[key] !== applied()[key]),
        send: changes => actions.filter(changes),
        refuse: () => { view.notice.textContent = refusal; },
        accepted: () => { if (view.notice.textContent === refusal) view.notice.textContent = ''; },
      }));
      view.own(() => { picker = null; });
    }
    const flags = [
      ['sensitive', 'Sensitive'],
      ['required', 'Required'],
      ['value_set', 'Value set'],
      ['runtime_override', 'Runtime override']
    ];
    // Not shown for system parameters, which are set by the server, or beside Runtime override, which says more.
    const flagged = (item, key) => item[key] && !(key === 'value_set' && (item.runtime_override || item.object_type.name === 'system'));
    function paintRow(item, row) {
      const id = item[identity];
      if (!row) {
        const node = element('tr');
        node.dataset[parameter ? 'parameterId' : 'propertyId'] = id;
        const cells = Array.from({ length: parameter ? 5 : 3 }, () => element('td'));
        cells[0].className = parameter ? 'parameter-name' : 'override-property';
        if (parameter) cells[2].className = 'parameter-type';
        const name = element('span'), identityLabel = element('span', undefined, 'cell-detail');
        const type = parameter ? element('span', undefined, 'type-chip') : null;
        if (parameter) cells[2].append(type);
        cells[0].append(name);
        if (!parameter) cells[0].append(identityLabel);
        const shown = element('span'), told = element('span', undefined, 'visually-hidden');
        const preview = element('p', undefined, 'value-preview'), truncated = element('p', undefined, 'cell-detail');
        const value = element('details', undefined, 'row-disclosure'), valueSummary = element('summary'), full = element('p', undefined,
          'value-body bounded-detail');
        full.tabIndex = 0;
        full.setAttribute('role', 'region');
        full.setAttribute('aria-label', 'Full value');
        preview.append(shown, told);
        const whose = `${parameter ? `${item.name}, ` : ''}ID ${formatId(id)}`;
        valueSummary.append(element('span', `View value of ${whose}`, 'visually-hidden'));
        value.append(valueSummary, full);
        cells[valueColumn].append(preview, value, truncated);
        const details = parameter ? null : element('details', undefined, 'row-disclosure'), summary = parameter ? null : element('summary');
        summary?.append(element('span', `View path of ${whose}`, 'visually-hidden'));
        const values = {}, fullPath = parameter ? null : element('p', undefined, 'override-path bounded-detail');
        let noFlags = null;
        if (parameter) {
          const list = element('div', undefined, 'flag-chips');
          noFlags = element('span', '—');
          for (const [key] of flags) {
            values[key] = element('span', undefined, 'flag-chip');
            values[key].dataset.flag = key;
            list.append(values[key]);
          }
          list.append(noFlags);
          cells[4].append(list);
        } else {
          fullPath.tabIndex = 0;
          fullPath.setAttribute('role', 'region');
          fullPath.setAttribute('aria-label', 'Property path');
          details.append(summary, fullPath);
          cells[0].insertBefore(details, identityLabel);
        }
        node.append(...cells);
        row = {
          node,
          cells,
          name,
          type,
          identity: identityLabel,
          preview,
          shown,
          told,
          truncated,
          value,
          full,
          values,
          fullPath,
          noFlags
        };
        rows.set(id, row);
      }
      if (parameter) {
        row.node.title = `Parameter ID: ${formatId(id)}`;
        row.node.dataset.scope = item.object_type.name;
        text(row.name, item.name);
        text(row.cells[1], formatCode(item.object_type));
        text(row.type, item.sql_type === '' ? '(empty)' : item.sql_type);
        row.type.dataset.family = parameterTypeFamily(item.sql_type);
        for (const [key, label] of flags) {
          text(row.values[key], flagged(item, key) ? label : '');
          row.values[key].hidden = !flagged(item, key);
        }
        row.noFlags.hidden = flags.some(([key]) => flagged(item, key));
        text(row.noFlags, row.noFlags.hidden ? '' : '—');
      } else {
        text(row.identity, `ID: ${formatId(id)}`);
        text(row.name, clippedText(item.property_path, 160) ?? item.property_path);
        text(row.fullPath, item.property_path);
        text(row.cells[2], formatBoolean(item.sensitive));
      }
      const value = item.redacted ? `Redacted (${item.redaction_reason})` : item.value === null ? 'NULL' : item.value === ''
        ? '(empty)' : item.value;
      const clipped = clippedText(value, 160);
      const kind = item.redacted || item.value === null || item.value === '' ? 'marker' : 'raw';
      row.preview.dataset.valueKind = row.full.dataset.valueKind = kind;
      text(row.shown, clipped ?? value);
      // A stored text can read like a marker; its font and colour tell them apart on screen, these words to a screen reader.
      text(row.told, item.redacted ? '' : item.value === null ? ' database null' : item.value === '' ? ' text of no characters' : '');
      // Clear old text when a value becomes redacted; hidden content is not a redaction boundary.
      text(row.full, item.redacted ? '' : item.value ?? '');
      row.value.hidden = item.redacted || item.value === null || clipped === null && !item.truncated;
      if (row.value.hidden) row.value.open = false;
      row.truncated.hidden = !item.truncated;
      text(row.truncated, item.truncated ? `First ${display.count(metadata.limits.max_text_characters)} characters.` : '');
      return row;
    }
    return {
      paintRow,
      loading: `Loading ${resource}…`,
      notLoaded: `No ${resource} loaded.`,
      previousPage: `Previous ${parameter ? 'parameter' : 'override'} page shown.`,
      disabled: [...presets.map(({ button }) => button), ...(parameter ? [controls.custom, controls.apply, controls.reset,
        ...choices.scope.values(), ...choices.sql_type.values(), get('types-all'), get('types-none')] : [])],
      filters(state) {
        for (const { scope, button } of presets) button.setAttribute('aria-pressed', String(scope === state.query.scope));
        if (!parameter) return;
        picker.sync(state);
        const { scope, sql_type: types } = state.query;
        // The boxes follow the applied filter: a draft in the open popover survives a refresh of the same filter only.
        const filter = JSON.stringify([scope, types]);
        if (filter !== shownFilter || !get('filter-options').matches(':popover-open')) restore();
        shownFilter = filter;
        const custom = Boolean(scope?.includes(',')) || types !== undefined;
        controls.custom.setAttribute('aria-pressed', String(custom));
        showReset(controls.reset, controls.custom, custom);
        controls.custom.title = custom ? [scope && `Scope: ${scope.split(',').map(titleCase).join(', ')}`,
          types && `Type: ${types.split(',').join(', ')}`].filter(Boolean).join(' · ') : '';
      },
      emptyMessage(_page, number) {
        const { scope, sql_type: types } = view.state.query;
        const custom = types !== undefined || scope?.includes(',');
        const label = scope === undefined ? resource : `${scope} parameters`;
        if (number > 1) return `No ${custom ? 'parameters matching this filter' : label} remain on this page. Use Previous or First page.`;
        return custom ? 'No parameters match this filter.' : `No ${label}.`;
      },
      hide: () => picker?.close({ commit: false }),
      afterStatus: () => picker?.settled(),
      beforeDispose: () => picker?.dispose(),
      availability() {
        if (!parameter) get('policy').hidden = !enabled || metadata.capabilities.override_values;
      },
      pageInfo: (page, state) => `Page ${display.count(state.pageNumber)} · ${display.quantity(page.data.length, resource.slice(0, -1))}`
    };
  });
}
export const mountParameters = (root, options) => mountValueTable(root, options, 'parameters');
export const mountOverrides = (root, options) => mountValueTable(root, options, 'overrides');
