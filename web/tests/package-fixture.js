// Small package files as the designer writes them, made from a list of steps.
import { XMLParser } from './xml-dom.js';

globalThis.DOMParser ??= XMLParser;

const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const all = (values, make) => values.map(make).join('');

// A step is { name, type, disabled, at, size, open, steps, after, data }; `after` names steps of the same container, each
// as a name or as { step, value, op, any }.
export function packageText(steps, { format = '8', layout = true, extra = '', before = '<?xml version="1.0"?>\n' } = {}) {
  const places = [];
  const constraints = (items, path) => `<DTS:PrecedenceConstraints>${all(items, item => all(item.after ?? [], entry => {
    const { step, value, op, any } = typeof entry === 'string' ? { step: entry } : entry;
    return `<DTS:PrecedenceConstraint DTS:From="${escape(step.includes('\\') ? step : `${path}\\${step}`)}" DTS:To="${escape(`${path}\\${item.name}`)}"${
      value === undefined ? '' : ` DTS:Value="${value}"`}${op === undefined ? '' : ` DTS:EvalOp="${op}"`}${any ? '' : ' DTS:LogicalAnd="True"'} />`;
  }))}</DTS:PrecedenceConstraints>`;
  const write = (items, path) => `<DTS:Executables>${all(items, item => {
    const own = `${path}\\${item.name}`, type = item.type ?? (item.steps ? 'STOCK:SEQUENCE' : 'Microsoft.ExecuteSQLTask');
    places.push({ ...item, path: own });
    return `<DTS:Executable DTS:refId="${escape(own)}" DTS:ObjectName="${escape(item.name)}" DTS:ExecutableType="${escape(type)}"${
      item.disabled ? ' DTS:Disabled="True"' : ''}>${item.data ?? ''}${item.steps ? write(item.steps, own) : ''}</DTS:Executable>`;
  })}</DTS:Executables>${constraints(items, path)}`;
  const body = write(steps, 'Package');
  const graph = all(places.filter(({ at }) => at), ({ path, at, size = [160, 42], steps: inner, open = true }) =>
    `<${inner ? 'ContainerLayout' : 'NodeLayout'}${inner && !open ? ' IsExpanded="False"' : ''} Id="${escape(path)}" TopLeft="${at}" Size="${size}" />`);
  const drawing = layout === true ? `<?xml version="1.0"?>\n<Objects Version="8"><Package design-time-name="Package"><LayoutInfo>`
    + `<GraphLayout xmlns="clr-namespace:Microsoft">${graph}</GraphLayout></LayoutInfo></Package></Objects>` : layout || '';
  return `${before}<DTS:Executable xmlns:DTS="www.microsoft.com/SqlServer/Dts" DTS:refId="Package" DTS:ObjectName="Package1">`
    + `<DTS:Property DTS:Name="PackageFormatVersion">${format}</DTS:Property>${extra}${body}${
      drawing ? `<DTS:DesignTimeProperties><![CDATA[${drawing}]]></DTS:DesignTimeProperties>` : ''}</DTS:Executable>`;
}

export const packageFile = (text, name = 'Load.dtsx') => new File([text], name);
