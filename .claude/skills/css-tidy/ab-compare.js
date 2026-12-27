// Computed-style A/B for the css-tidy skill (docs/ACCEPTANCE.md#computed-style-comparison).
// Paste this file's text into the in-app browser's javascript_tool once per page load; it defines window.cssAB.
//   1. await cssAB.load(['<baseline of styles.css>', '<baseline of tree.css>'])   fetch both first, in a call of their own
//      (CSP: same origin only), in this order; a page that has not loaded the Tree tab's sheet is compared without it
//   2. cssAB.compare({ theme: 'light' })          one synchronous snapshot/swap/snapshot/restore
//      cssAB.compare({ theme: 'dark', control: true })  adds a positive control that must show up on <body>
// Fetching between the two snapshots would let auto refresh change the page, so compare() never awaits.
window.cssAB = (() => {
  let baseline = null;
  // Standard properties only: skip custom properties and vendor-prefixed names.
  const names = style => [...style].filter(name => !name.startsWith('--') && !name.startsWith('-'));
  const describe = element => {
    const parts = [];
    for (let node = element; node && node.nodeType === 1 && parts.length < 4; node = node.parentElement) {
      const id = node.id ? `#${node.id}` : '';
      const data = [...node.attributes].find(attribute => attribute.name.startsWith('data-'))?.name;
      parts.unshift(`${node.localName}${id}${node.classList[0] ? `.${node.classList[0]}` : ''}${data && !id ? `[${data}]` : ''}`);
      if (id) break;
    }
    return parts.join(' > ');
  };
  function snapshot(elements) {
    return elements.map(element => ['', '::before', '::after'].map(pseudo => {
      const style = getComputedStyle(element, pseudo || null);
      // A pseudo-element without content does not render; its values only echo the element's.
      if (pseudo && style.content === 'none') return null;
      return Object.fromEntries(names(style).map(name => [name, style.getPropertyValue(name)]));
    }));
  }
  // `edit` may change the fetched texts, e.g. to rename one rule's selector and prove the comparison catches it.
  async function load(urls, edit = text => text) {
    baseline = await Promise.all([urls].flat().map(async url => {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Baseline sheet ${url}: HTTP ${response.status}`);
      return edit(await response.text());
    }));
    return `${baseline.map(text => text.length).join(' + ')} characters loaded`;
  }
  function compare({ theme, control = false, limit = 40 } = {}) {
    if (baseline === null) throw new Error('Call cssAB.load(urls) first');
    const links = [...document.querySelectorAll('link[rel="stylesheet"]')].filter(link => !link.disabled);
    if (links.length > baseline.length) throw new Error(`The page has ${links.length} stylesheets, the baseline ${baseline.length}`);
    const root = document.documentElement;
    const previousTheme = root.dataset.theme;
    if (theme) root.dataset.theme = theme;
    // adoptedStyleSheets is a live array: copy it, or restoring it would keep the baseline sheet attached and
    // every later comparison would compare the baseline with itself.
    const adopted = [...document.adoptedStyleSheets];
    if (adopted.length) throw new Error('The page already has adopted style sheets; reload it before comparing');
    const elements = [root, document.body, ...document.body.querySelectorAll('*')];
    const started = performance.now();
    const candidate = snapshot(elements);
    const sheets = baseline.slice(0, links.length);
    if (control) sheets.push('html body { outline: 3px dotted rgb(1, 2, 3); }');
    const adopt = sheets.map(text => { const sheet = new CSSStyleSheet(); sheet.replaceSync(text); return sheet; });
    links.forEach(link => { link.disabled = true; });
    document.adoptedStyleSheets = [...adopted, ...adopt];
    let before;
    try { before = snapshot(elements); }
    finally {
      document.adoptedStyleSheets = adopted;
      links.forEach(link => { link.disabled = false; });
      if (theme) { if (previousTheme === undefined) delete root.dataset.theme; else root.dataset.theme = previousTheme; }
    }
    const differences = [];
    elements.forEach((element, index) => ['', '::before', '::after'].forEach((pseudo, slot) => {
      const a = before[index][slot], b = candidate[index][slot];
      if (!a && !b) return;
      if (!a || !b) { differences.push({ body: element === document.body, element: describe(element), pseudo, property: 'content', before: a ? 'rendered' : 'none', after: b ? 'rendered' : 'none' }); return; }
      for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (a[name] !== b[name]) differences.push({ body: element === document.body, element: describe(element), pseudo, property: name, before: a[name], after: b[name] });
      }
    }));
    const controlled = item => item.body && !item.pseudo && item.property.startsWith('outline');
    const controlSeen = differences.some(controlled);
    return {
      theme: theme ?? previousTheme ?? 'system', width: innerWidth, elements: elements.length,
      milliseconds: Math.round(performance.now() - started), stylesheetsSwapped: links.length,
      control: control ? (controlSeen ? 'seen' : 'MISSING') : 'off',
      differences: differences.length - (control ? differences.filter(controlled).length : 0),
      // The control's own outline differences on <body> are expected and not counted.
      sample: differences.filter(item => !(control && controlled(item))).slice(0, limit).map(({ body, ...item }) => item),
    };
  }
  return { load, compare };
})();
'cssAB ready';
