import { drawIcon } from './diagram-frame.js';
import { formatCode } from './display.js';

const ring = 'M8 1.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13';
// Each result has a shape of its own, so that none is told by its colour alone. A missing one is an empty ring.
const marks = { 0: 'M5 8.3l2.2 2.2 4-4.8', 1: 'M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8', 2: 'M8 8h.01', 3: 'M5.7 10.3l4.6-4.6',
  unknown: 'M6.3 6.4a1.75 1.75 0 1 1 2.5 1.6c-.6.3-.8.6-.8 1.1M8 11.4h.01', complete: 'M5 8h6' };

// What a recorded row says of its end: a result, or for a package start its recording state. Never that it runs.
export const resultKey = (tree, seen) => tree.isStart(seen) ? seen.state : seen.result === null ? ''
  : seen.result.name === 'unknown' ? 'unknown' : String(seen.result.code);
export const resultText = (tree, seen) => tree.isStart(seen) ? seen.state === 'complete' ? 'Start/end recorded' : 'End unconfirmed'
  : seen.result === null ? 'No result recorded' : formatCode(seen.result);

// The icon of a result, with its words for assistive technology and the pointer.
export function createMark(document) {
  const node = document.createElement('span'), words = document.createElement('span'), icon = drawIcon(document, '', ring, '');
  node.className = 'tree-result';
  words.className = 'visually-hidden';
  node.append(icon, words);
  return { node, set(tree, seen) {
    const key = seen ? resultKey(tree, seen) : '', text = seen ? resultText(tree, seen) : '';
    if (words.textContent !== text) words.textContent = text;
    if (node.title !== text) node.title = text;
    if (node.dataset.result === key) return;
    node.dataset.result = key;
    icon.children[1].setAttribute('d', marks[key] ?? '');
  } };
}
