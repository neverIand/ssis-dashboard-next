import { badResponse } from './api.js';
import { formatId } from './display.js';
import { codePointCount, observationText, readObservationMeta } from './observation-page.js';

const identities = { parameters: 'execution_parameter_id', overrides: 'property_id' };
const parameterTypes = { 20: 'project', 30: 'package', 50: 'system' };
export const parameterScopes = Object.values(parameterTypes);

// Each value section's orders, declared once: the query check, the initial order (the first, ascending), the Sort
// select and the header buttons use them. Scope orders by its code (project, package, system); ties within a scope,
// name or path go by the row's ID. The Property column shows the path and its ID; its header sorts by path.
export const valueSorts = {
  parameters: [{ key: 'object_type', label: 'Scope', header: true }, { key: 'name', label: 'Parameter', header: true }],
  overrides: [{ key: 'property_id', label: 'Property ID' }, { key: 'property_path', label: 'Property', header: true }],
};
const sortKeys = section => valueSorts[section].map(item => item.key);
// Each section always names its order.
function valueQuery(value, metadata, section, sorts) {
  if ((value.section !== undefined && value.section !== section) || !Number.isSafeInteger(value.limit)
      || value.limit < 1 || value.limit > metadata.limits.max_limit || !sorts.includes(value.sort)
      || !['asc', 'desc'].includes(value.direction)) throw new TypeError();
  return { section, limit: value.limit, sort: value.sort, direction: value.direction };
}
export function parameterQuery(value, metadata) {
  const query = valueQuery(value, metadata, 'parameters', sortKeys('parameters'));
  if (value.scope === undefined) return query;
  if (!parameterScopes.includes(value.scope)) throw new TypeError();
  return { ...query, scope: value.scope };
}

export function overrideQuery(value, metadata) {
  if (value.scope !== undefined) throw new TypeError();
  return valueQuery(value, metadata, 'overrides', sortKeys('overrides'));
}

function readValuePage(response, query, metadata, display, section) {
  try {
    const identity = identities[section];
    const parameter = section === 'parameters';
    readObservationMeta(response, query, metadata, display, { availability: false });
    if (response.meta.section !== section) throw new TypeError();
    // Scope and ID order are checked here. Name and path order follow the catalog's collation, which the browser
    // cannot reproduce; identical names or paths tie under every collation, so their IDs must follow the direction.
    const descending = query.direction === 'desc', byType = parameter && query.sort === 'object_type';
    const byId = !parameter && query.sort === 'property_id';
    const lastIdByName = new Map(), lastIdByPath = new Map();
    let previous = null, previousType = null;
    const seen = new Set();
    for (const row of response.data) {
      if (row[identity] === null) throw new TypeError();
      formatId(row[identity]);
      const id = BigInt(row[identity]);
      if (seen.has(id) || id > BigInt(response.meta.upper_id)) throw new TypeError();
      seen.add(id);
      for (const field of ['sensitive', 'redacted', 'truncated']) if (typeof row[field] !== 'boolean') throw new TypeError();
      if (section === 'parameters') {
        const code = row.object_type?.code;
        if (!Number.isSafeInteger(code) || code < -32768 || code > 32767
            || row.object_type.name !== (parameterTypes[code] ?? 'unknown')
            || query.scope !== undefined && row.object_type.name !== query.scope) throw new TypeError();
        if (byType && previous !== null && (descending ? code > previousType || code === previousType && id >= previous
          : code < previousType || code === previousType && id <= previous)) throw new TypeError();
        const sameName = lastIdByName.get(row.name);
        if (!byType && sameName !== undefined && (descending ? id >= sameName : id <= sameName)) throw new TypeError();
        lastIdByName.set(row.name, id);
        previousType = code;
        for (const field of ['name', 'sql_type']) {
          if (row[field] === null) throw new TypeError();
          observationText(row[field], 128, true);
        }
        if (!row.name || row.name.includes('\0')) throw new TypeError();
        for (const field of ['required', 'value_set', 'runtime_override']) if (typeof row[field] !== 'boolean') throw new TypeError();
      } else {
        if (byId && previous !== null && (descending ? id >= previous : id <= previous)) throw new TypeError();
        if (typeof row.property_path !== 'string' || !row.property_path || row.property_path.includes('\0')) throw new TypeError();
        const samePath = lastIdByPath.get(row.property_path);
        if (!byId && samePath !== undefined && (descending ? id >= samePath : id <= samePath)) throw new TypeError();
        lastIdByPath.set(row.property_path, id);
        observationText(row.property_path, 4000, true);
        if (!metadata.capabilities.override_values && !row.sensitive
            && (!row.redacted || row.redaction_reason !== 'policy')) throw new TypeError();
      }
      previous = id;
      if (row.sensitive && (!row.redacted || row.redaction_reason !== 'sensitive')) throw new TypeError();
      if (row.redacted) {
        // Never inspect or stringify text supplied in violation of sensitivity or policy.
        if (row.value !== null || row.truncated || !['sensitive', 'policy'].includes(row.redaction_reason)
            || (row.redaction_reason === 'sensitive' && !row.sensitive)) throw new TypeError();
      } else {
        if (row.redaction_reason !== null) throw new TypeError();
        observationText(row.value, metadata.limits.max_text_characters);
        if (row.truncated && (row.value === null
            || codePointCount(row.value) !== metadata.limits.max_text_characters)) throw new TypeError();
      }
    }
    return response;
  } catch { throw badResponse(response); }
}
export const readParameterPage = (response, _executionId, query, metadata, display) => readValuePage(response, query, metadata, display,
  'parameters');
export const readOverridePage = (response, _executionId, query, metadata, display) => readValuePage(response, query, metadata, display,
  'overrides');
