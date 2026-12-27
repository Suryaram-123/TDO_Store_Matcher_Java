/* Runs the analysis off the main thread so the page stays responsive. Files never leave the browser. */
importScripts('xlsx.js', 'engine.js');
onmessage = async e => {
  try {
    const r = await self.TDOEngine.processWorkbook(e.data.matches, e.data.browser);
    postMessage({ ok: true, result: r }, [r.bytes.buffer]);
  } catch (err) {
    postMessage({ ok: false, error: String((err && err.message) || err) });
  }
};
