// node:test reporter for tidy.py: one JSON line per finished test, with its test file, nesting path, result and duration.
// Node prints one file's tests after another and ends each file with a summary that names it and counts its tests. A
// helper's own file is therefore never taken for the test file, and a file that stopped early or registered no test does
// not match its summary: that is a failure here, whatever Node's exit code says.
const outcome = (type, data) => data.skip !== undefined ? 'skip' : data.todo !== undefined ? 'todo' : type === 'test:pass' ? 'pass' : 'fail';
const line = value => `${JSON.stringify(value)}\n`;
const problem = (file, text) => line({ problem: true, file, path: [text], name: text, at: [], result: 'fail', ms: 0 });
export default async function* (events) {
  let open = [], rows = [];   // the tests now open, by depth; the current file's finished tests
  for await (const { type, data } of events) {
    if (type === 'test:start') {
      open.length = data.nesting;
      open.push(data);
    } else if (type === 'test:summary') {
      const file = data.file ?? rows[0]?.file;
      for (const row of rows) yield line({ ...row, file });
      if (data.file && (data.counts.tests !== rows.length || !rows.length) || !data.file && rows.length) {
        yield problem(file, `(${rows.length} tests reported, ${data.file ? data.counts.tests : 'none'} counted at the end of the file)`);
      }
      if (!data.file) yield line({ total: data.counts.tests });
      open = []; rows = [];
    } else if ((type === 'test:pass' || type === 'test:fail') && data.details?.type !== 'suite') {
      // The file itself, reported as a test because it registered none: it has no summary of its own.
      if (data.nesting === 0 && data.file && data.file.replaceAll('\\', '/').endsWith(`/${data.name.replaceAll('\\', '/')}`)) {
        yield problem(data.file, '(the file ended without registering a test, or failed to load)');
        continue;
      }
      const chain = [...open.slice(0, data.nesting), data], path = chain.map(item => item.name);
      rows.push({ file: data.file, path, name: path.join(' > '), at: chain.map(item => [item.file, item.line]), result: outcome(type, data),
        ms: Math.round(data.details?.duration_ms ?? 0) });
    }
  }
}
