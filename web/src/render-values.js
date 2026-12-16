import { formatBoolean, formatCode, formatId } from './display.js';
import { clippedText } from './observation-page.js';
import { mountSectionTable } from './section-table.js';
import { requireNodes } from './mount-parts.js';
import { parameterScopes } from './values.js';

const typeFamilies = {
  String: 'text', Byte: 'integer', SByte: 'integer', Int16: 'integer', Int32: 'integer', Int64: 'integer',
  UInt32: 'integer', UInt64: 'integer', Decimal: 'decimal', Double: 'decimal', Single: 'decimal',
  Boolean: 'boolean', DateTime: 'datetime'
};
export const parameterTypeFamily = type => Object.hasOwn(typeFamilies, type) ? typeFamilies[type] : 'other';

function mountValueTable(root, { metadata, actions }, resource) {
  const parameter = resource === 'parameters', identity = parameter ? 'execution_parameter_id' : 'property_id';
  const valueColumn = parameter ? 3 : 1, enabled = metadata.capabilities.values;
  return mountSectionTable(root, { metadata, actions }, {
    resource,
    columns: parameter ? 5 : 3,
    identity,
    enabled,
    capability: true,
    ...(parameter ? {
      controlNames: ['toggle', 'retry', 'sort', 'previous', 'next', 'latest', 'limit', 'scroll'],
      // Scope orders by its code (project, package, system); ties within a scope or name go by parameter ID.
      sorts: [{ key: 'object_type', label: 'Scope', header: true }, { key: 'name', label: 'Parameter', header: true }]
    } : {})
  }, view => {
    const { get, rows, element, text, display } = view;
    if (!parameter) requireNodes('override policy', get('policy'));
    const presets = parameter ? [undefined, ...parameterScopes].map(scope => {
      const key = `scope-${scope ?? 'all'}`, button = get(key);
      view.controls[key] = button;
      view.listen(button, 'click', () => {
        if (!view.panel.hidden && view.state?.open && scope !== view.state.query.scope) actions.scope(scope);
      });
      return { scope, button };
    }) : [];
    const flags = [
      ['sensitive', 'Sensitive'],
      ['required', 'Required'],
      ['value_set', 'Value set'],
      ['runtime_override', 'Runtime override']
    ];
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
        const preview = element('p', undefined, 'value-preview'), truncated = element('p', undefined, 'cell-detail');
        const value = element('details', undefined, 'row-disclosure'), valueSummary = element('summary'), full = element('p', undefined,
          'value-body bounded-detail');
        full.tabIndex = 0;
        full.setAttribute('role', 'region');
        full.setAttribute('aria-label', 'Full value');
        valueSummary.append(element('span', 'View value', 'visually-hidden'));
        value.append(valueSummary, full);
        cells[valueColumn].append(preview, value, truncated);
        const details = parameter ? null : element('details', undefined, 'row-disclosure'), summary = parameter ? null : element('summary');
        summary?.append(element('span', 'View path', 'visually-hidden'));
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
          text(row.values[key], item[key] ? label : '');
          row.values[key].hidden = !item[key];
        }
        row.noFlags.hidden = flags.some(([key]) => item[key]);
        text(row.noFlags, row.noFlags.hidden ? '' : '—');
      } else {
        text(row.identity, `ID: ${formatId(id)}`);
        text(row.name, clippedText(item.property_path, 160) ?? item.property_path);
        text(row.fullPath, item.property_path);
        text(row.cells[2], formatBoolean(item.sensitive));
      }
      const value = item.redacted ? `Redacted (${item.redaction_reason})` : item.value === null ? 'NULL (unredacted)' : item.value === ''
        ? '(empty)' : item.value;
      const clipped = clippedText(value, 160);
      const kind = item.redacted || item.value === null || item.value === '' ? 'marker' : 'raw';
      row.preview.dataset.valueKind = row.full.dataset.valueKind = kind;
      text(row.preview, clipped ?? value);
      // Clear old text when a value becomes redacted; hidden content is not a redaction boundary.
      text(row.full, item.redacted ? '' : item.value ?? '');
      row.value.hidden = item.redacted || item.value === null || clipped === null && !item.truncated;
      if (row.value.hidden) row.value.open = false;
      row.truncated.hidden = !item.truncated;
      text(row.truncated, item.truncated ? `Truncated to ${metadata.limits.max_text_characters} characters.` : '');
      return row;
    }
    return {
      paintRow,
      loading: `Loading ${resource}…`,
      notLoaded: `No ${resource} loaded.`,
      previousPage: `Previous ${parameter ? 'parameter' : 'override'} page shown.`,
      disabled: presets.map(({ button }) => button),
      filters(state) {
        for (const { scope, button } of presets) button.setAttribute('aria-pressed', String(scope === state.query.scope));
      },
      emptyMessage(_page, number) {
        const scope = view.state.query.scope;
        const label = scope === undefined ? resource : `${scope} parameters`;
        return number > 1 ? `No ${label} remain on this page. Use Previous or First page.` : `No ${label}.`;
      },
      availability() {
        if (!parameter) get('policy').hidden = !enabled || metadata.capabilities.override_values;
      },
      pageInfo: (page, state) => `Page ${display.count(state.pageNumber)} · ${display.count(page.data.length)} ${resource}`
    };
  });
}
export const mountParameters = (root, options) => mountValueTable(root, options, 'parameters');
export const mountOverrides = (root, options) => mountValueTable(root, options, 'overrides');
