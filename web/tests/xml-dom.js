// A small XML reader with the DOM that package-file.js uses, as Node has none. Browsers read real files with their own.
const entities = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const plain = text => text.replace(/&(\w+);/g, (_, name) => entities[name]);

class Element {
  constructor(tag, parent, spaces) {
    const [local, prefix = ''] = tag.split(':').reverse();
    Object.assign(this, { localName: local, prefix, parent, spaces, attributes: new Map(), children: [], content: [] });
  }
  get namespaceURI() { return this.spaces[this.prefix] ?? null; }
  get textContent() { return this.content.map(part => typeof part === 'string' ? part : part.textContent).join(''); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  getAttributeNS(space, name) {
    const prefix = Object.keys(this.spaces).find(key => key && this.spaces[key] === space);
    return this.attributes.get(`${prefix}:${name}`) ?? null;
  }
  getElementsByTagNameNS(space, name) {
    return this.children.flatMap(child => [
      ...(child.localName === name && (space === '*' || child.namespaceURI === space) ? [child] : []), ...child.getElementsByTagNameNS(space, name)]);
  }
}

const token = /<!--[^]*?-->|<\?[^]*?\?>|<!\[CDATA\[([^]*?)\]\]>|<\/([\w:.]+)\s*>|<([\w:.]+)((?:\s+[\w:.-]+\s*=\s*"[^"<]*")*)\s*(\/?)>|([^<]+)/y;

export class XMLParser {
  parseFromString(text) {
    const holder = new Element('#document', null, {});
    let current = holder, at = token.lastIndex = 0;
    for (let match; at < text.length; at = token.lastIndex) {
      match = token.exec(text);
      if (!match) break;
      const [, data, end, tag, attributes, empty, words] = match;
      if (data !== undefined) current.content.push(data);
      else if (words !== undefined) current.content.push(plain(words));
      else if (end !== undefined) {
        if (current === holder || end !== [current.prefix, current.localName].filter(Boolean).join(':')) { at = -1; break; }
        current = current.parent;
      } else if (tag !== undefined) {
        const node = new Element(tag, current, { ...current.spaces });
        for (const [, name, value] of attributes.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) {
          node.attributes.set(name, plain(value));
          if (name === 'xmlns') node.spaces[''] = value; else if (name.startsWith('xmlns:')) node.spaces[name.slice(6)] = value;
        }
        current.children.push(node);
        current.content.push(node);
        if (!empty) current = node;
      }
    }
    const [top, ...others] = holder.children;
    if (at === text.length && current === holder && top && !others.length) return Object.assign(holder, { documentElement: top });
    const failed = new Element('html', holder, {});
    failed.children.push(new Element('parsererror', failed, {}));
    return Object.assign(holder, { children: [failed], documentElement: failed });
  }
}
