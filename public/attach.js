const Attach = (() => {
  const $ = id => document.getElementById(id);
  const CDN = 'https://cdn.jsdelivr.net/npm/';
  const MAX_TEXT = 200000;
  let items = [], loading = 0;

  const script = src => new Promise((ok, fail) => {
    if (document.querySelector(`script[src="${src}"]`)) return ok();
    const s = document.createElement('script');
    s.src = src; s.onload = ok;
    s.onerror = () => { s.remove(); fail(new Error('Couldn’t load the file reader. Check your connection.')); };
    document.head.append(s);
  });

  // Shrink photos so the request stays small; also converts to JPEG
  async function photo(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image(); img.src = url; await img.decode();
      const k = Math.min(1, 1024 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = img.width * k; c.height = img.height * k;
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.75);
    } finally { URL.revokeObjectURL(url); }
  }

  async function pdf(file) {
    await script(CDN + 'pdfjs-dist@3.11.174/build/pdf.min.js');
    pdfjsLib.GlobalWorkerOptions.workerSrc = CDN + 'pdfjs-dist@3.11.174/build/pdf.worker.min.js';
    const doc = await pdfjsLib.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
    let text = '';
    const scan = async () => { // no text layer: send the first pages as photos
      const out = [];
      for (let n = 1; n <= Math.min(doc.numPages, 4); n++) {
        const page = await doc.getPage(n), vp = page.getViewport({ scale: 1.6 });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        out.push({ name: `${file.name} p.${n}`, image: c.toDataURL('image/jpeg', 0.75) });
      }
      return out;
    };
    for (let n = 1; n <= doc.numPages && text.length < MAX_TEXT; n++) {
      const page = await (await doc.getPage(n)).getTextContent();
      text += page.items.map(i => i.str + (i.hasEOL ? '\n' : '')).join('') + '\n';
    }
    return text.trim() ? text : scan();
  }

  async function read(file) {
    const name = file.name;
    if (file.type.startsWith('image/')) {
      if (items.filter(i => i.image).length >= 4) throw new Error('You can add up to 4 photos at a time.');
      return { name, image: await photo(file) };
    }
    if (file.size > 200e6) throw new Error(`${name} is over 200 MB.`);
    let text, label;
    if (/\.pdf$/i.test(name)) { const got = await pdf(file); if (typeof got !== 'string') return got; text = got; }
    else if (/\.docx$/i.test(name)) {
      await script(CDN + 'mammoth@1.11.0/mammoth.browser.min.js');
      text = (await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })).value;
    } else if (/\.zip$/i.test(name)) {
      await script(CDN + 'jszip@3.10.1/dist/jszip.min.js');
      const zip = await JSZip.loadAsync(file);
      // leave out secrets, installed packages and generated files
      const skip = /(^|\/)(node_modules|\.git|\.netlify|__MACOSX)\/|(^|\/)(\.env[^\/]*|package-lock\.json)$|\.(pem|key)$/i;
      text = '';
      for (const entry of Object.values(zip.files)) {
        if (text.length > MAX_TEXT) break;
        if (entry.dir || skip.test(entry.name)) continue;
        const body = await entry.async('string');
        if (!body.includes('\u0000')) text += `## ${entry.name}\n${body}\n\n`; // skips pictures and other binary files
      }
    } else if (/\.xlsx?$/i.test(name)) {
      await script(CDN + 'xlsx@0.18.5/dist/xlsx.full.min.js');
      const book = XLSX.read(await file.arrayBuffer());
      text = book.SheetNames.map(n => `## ${n}\n${XLSX.utils.sheet_to_csv(book.Sheets[n])}`).join('\n\n');
    } else {
      text = await file.slice(0, 1e6).text(); // only the start of a big file is needed
      if (text.includes('\u0000')) throw new Error(`${name} isn’t a supported file type.`);
    }
    if (!text.trim()) throw new Error(`No text found in ${name}. For a scanned file, add a clear photo of the page.`);
    const room = MAX_TEXT - items.reduce((n, i) => n + (i.text?.length || 0), 0);
    if (room <= 0) throw new Error('Too much text. Remove a file first.');
    if (text.length > room) alert(`${name} is long, so only the first part will be sent.`);
    return { name, text: text.slice(0, room), label };
  }

  function draw() {
    $('chips').replaceChildren(...items.map(item => {
      const chip = document.createElement('span');
      chip.className = 'chip';
      if (item.image) { const img = new Image(); img.src = item.image; img.alt = ''; chip.append(img); }
      const label = document.createElement('span'); label.textContent = item.name;
      const x = document.createElement('button');
      x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', 'Remove ' + item.name);
      x.onclick = () => { items = items.filter(i => i !== item); draw(); };
      chip.append(label, x);
      return chip;
    }));
    if (loading) $('chips').append(Object.assign(document.createElement('span'), { className: 'chip', textContent: 'Reading…' }));
  }

  async function add(files) {
    for (const file of files) {
      loading++; draw();
      try { items.push(...[].concat(await read(file))); }
      catch (e) { alert(e.message || `Couldn’t read ${file.name}.`); }
      loading--; draw();
    }
  }

  $('plus').onclick = () => $('file').click();
  $('file').onchange = e => { add([...e.target.files]); e.target.value = ''; };
  $('input').addEventListener('paste', e => {
    if (e.clipboardData.files.length) { e.preventDefault(); add([...e.clipboardData.files]); }
  });
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => { e.preventDefault(); add([...e.dataTransfer.files]); });

  return {
    get items() { return items; },
    get busy() { return loading > 0; },
    set(list) { items = list; draw(); }
  };
})();
