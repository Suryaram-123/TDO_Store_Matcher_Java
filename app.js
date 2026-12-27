/* UI workflow - port of app.py */
(function () {
'use strict';
const $ = id => document.getElementById(id);
const files = { matches: null, browser: null };
const MAX_BYTES = 200 * 1024 * 1024;
let output = null, generation = 0;

function formatSize(n) {
  if (n >= 1048576) return (n / 1048576).toFixed(1) + 'MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + 'KB';
  return n + 'B';
}
function outputName() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `dupe_output_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.xlsx`;
}
function formatElapsed(seconds) {
  const total = Math.max(0, Math.round(seconds)), m = Math.floor(total / 60), s = total % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}
function el(tag, props, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

/* Changing either file clears the previous result, as in app.py */
function reset() {
  generation++;
  output = null;
  $('result').hidden = true;
  $('error').hidden = true;
  $('spinner').hidden = true;
  const { matches: m, browser: b } = files;
  $('ready').textContent = m && b ? `Ready: ${m.name} + ${b.name}`
    : m ? 'Matches To Review selected. Upload Dupe Browser to continue.'
    : b ? 'Dupe Browser selected. Upload Matches To Review to continue.'
    : 'Upload any files or drag and drop here';
  $('run').disabled = !(m && b);
}

for (const box of document.querySelectorAll('.uploader')) {
  const slot = box.dataset.slot;
  const input = el('input', { type: 'file', id: 'file-' + slot });
  const browse = el('button', { type: 'button', className: 'browse', textContent: 'Browse files' });
  const zone = el('div', { className: 'dropzone' },
    el('span', { textContent: 'Drag and drop file here' }),
    el('small', { textContent: 'Limit 200MB per file' }), browse, input);
  const list = el('div', {});
  box.append(zone, list);

  const set = file => {
    list.textContent = '';
    files[slot] = null;
    reset();
    if (!file) return;
    if (file.size > MAX_BYTES) {
      list.append(el('div', { className: 'file-row', textContent: `${file.name}: File must be 200.0MB or smaller.` }));
      return;
    }
    files[slot] = file;
    const remove = el('button', { type: 'button', className: 'remove', textContent: '×', title: 'Remove file' });
    remove.onclick = () => { input.value = ''; set(null); };
    list.append(el('div', { className: 'file-row' },
      el('span', { textContent: '📄' }),
      el('span', { className: 'name', textContent: file.name }),
      el('small', { textContent: formatSize(file.size) }), remove));
    reset();
  };
  zone.onclick = e => { if (e.target !== input) input.click(); };
  input.onchange = () => { if (input.files[0]) set(input.files[0]); };
  zone.ondragover = e => { e.preventDefault(); zone.classList.add('over'); };
  zone.ondragleave = () => zone.classList.remove('over');
  zone.ondrop = e => {
    e.preventDefault();
    zone.classList.remove('over');
    if (e.dataTransfer.files[0]) set(e.dataTransfer.files[0]);
  };
}
/* a file dropped beside a box should not replace the page */
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => e.preventDefault());

async function analyse(matches, browser) {
  const inMain = () => window.TDOEngine.processWorkbook(matches, browser);
  let worker;
  try { worker = new Worker('js/worker.js'); } catch (e) { return inMain(); }   // opened from disk
  return new Promise((resolve, reject) => {
    worker.onmessage = e => { worker.terminate(); e.data.ok ? resolve(e.data.result) : reject(new Error(e.data.error)); };
    worker.onerror = () => { worker.terminate(); inMain().then(resolve, reject); };
    worker.postMessage({ matches, browser });
  });
}

$('run').onclick = async () => {
  if (!files.matches || !files.browser) return;
  reset();
  const mine = generation;
  $('run').disabled = true;
  $('spinner').hidden = false;
  try {
    const start = performance.now();
    const read = async f => ({ name: f.name, buffer: await f.arrayBuffer() });
    const result = await analyse(await read(files.matches), await read(files.browser));
    if (mine !== generation) return;
    output = { bytes: result.bytes, name: outputName() };
    $('done').textContent = `Analysis complete in ${formatElapsed((performance.now() - start) / 1000)}. Ready to download.`;
    $('m-tdlinx').textContent = result.tdlinxRows;
    $('m-dupe').textContent = result.duplicateRows;
    $('result').hidden = false;
  } catch (err) {
    if (mine !== generation) return;
    $('error').textContent = (err && err.message) || String(err);
    $('error').hidden = false;
  }
  $('spinner').hidden = true;
  $('run').disabled = false;
};

$('download').onclick = () => {
  if (!output) return;
  const url = URL.createObjectURL(new Blob([output.bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  el('a', { href: url, download: output.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};

reset();
})();
