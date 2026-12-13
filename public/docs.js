// Turns <create_document> blocks written by the model into downloadable files, in the browser.
const Docs = (() => {
  const CDN = 'https://cdn.jsdelivr.net/npm/';
  const FORMATS = { pdf: 'PDF', docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint', md: 'Markdown', txt: 'Text', csv: 'CSV', html: 'Web page' };
  const MIME = {
    pdf: 'application/pdf', md: 'text/markdown', txt: 'text/plain', csv: 'text/csv', html: 'text/html',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  };
  const script = src => new Promise((ok, fail) => {
    if (document.querySelector(`script[src="${src}"]`)) return ok();
    const s = document.createElement('script');
    s.src = src; s.onload = ok;
    s.onerror = () => { s.remove(); fail(new Error('Couldn’t load the file maker. Check your connection.')); };
    document.head.append(s);
  });
  const dec = s => s.replace(/&(amp|lt|gt|quot|#39);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e]));
  const plain = toks => (toks || []).map(t => t.tokens ? plain(t.tokens) : dec(t.text ?? t.raw ?? '')).join('');
  const lex = md => marked.lexer(md);

  // Inline Markdown -> flat styled runs
  function runs(tokens, st = {}) {
    const out = [];
    for (const t of tokens || []) {
      if (t.type === 'strong') out.push(...runs(t.tokens, { ...st, bold: true }));
      else if (t.type === 'em') out.push(...runs(t.tokens, { ...st, italics: true }));
      else if (t.type === 'del') out.push(...runs(t.tokens, { ...st, strike: true }));
      else if (t.type === 'link') out.push(...runs(t.tokens, { ...st, link: t.href }));
      else if (t.type === 'codespan') out.push({ ...st, text: dec(t.text), code: true });
      else if (t.type === 'br') out.push({ ...st, text: '\n' });
      else if (t.tokens) out.push(...runs(t.tokens, st));
      else out.push({ ...st, text: dec(t.text ?? t.raw ?? '') });
    }
    return out;
  }
  const inlineOf = t => t.tokens || [{ type: 'text', text: t.text || '' }];

  // ---------- PDF ----------
  async function toPdf(md, name) {
    await script(CDN + 'pdfmake@0.2.20/build/pdfmake.min.js');
    await script(CDN + 'pdfmake@0.2.20/build/vfs_fonts.js');
    const pr = toks => runs(toks).map(r => ({
      text: r.text, bold: r.bold, italics: r.italics, link: r.link,
      decoration: r.strike ? 'lineThrough' : r.link ? 'underline' : undefined,
      background: r.code ? '#eeeeee' : undefined, fontSize: r.code ? 9.5 : undefined }));
    const block = t => {
      switch (t.type) {
        case 'heading': return { text: pr(t.tokens), style: 'h' + Math.min(t.depth, 4) };
        case 'paragraph': case 'text': return { text: pr(inlineOf(t)), margin: [0, 0, 0, 8] };
        case 'list': return { [t.ordered ? 'ol' : 'ul']: t.items.map(i => ({ stack: i.tokens.map(block).filter(Boolean), margin: [0, 0, 0, 2] })),
          start: t.ordered ? (t.start || 1) : undefined, margin: [0, 0, 0, 8] };
        case 'table': {
          const cell = (c, head) => ({ text: pr(c.tokens), bold: head, fillColor: head ? '#f0f0f0' : undefined, margin: [2, 3, 2, 3] });
          return { table: { headerRows: 1, dontBreakRows: true, widths: t.header.map(() => '*'),
            body: [t.header.map(c => cell(c, true)), ...t.rows.map(r => r.map(c => cell(c, false)))] },
            layout: { hLineColor: () => '#cccccc', vLineColor: () => '#cccccc', hLineWidth: () => .5, vLineWidth: () => .5 }, margin: [0, 0, 0, 10] };
        }
        case 'code': return { table: { widths: ['*'], body: [[{ text: t.text, fontSize: 8.5, preserveLeadingSpaces: true, margin: [6, 4, 6, 4] }]] },
          layout: { fillColor: () => '#f5f5f5', hLineWidth: () => 0, vLineWidth: () => 0 }, margin: [0, 0, 0, 10] };
        case 'blockquote': return { stack: t.tokens.map(block).filter(Boolean), margin: [14, 0, 0, 8], color: '#444444', italics: true };
        case 'hr': return { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 483, y2: 0, lineWidth: .5, lineColor: '#999999' }], margin: [0, 6, 0, 10] };
        default: return null;
      }
    };
    const def = {
      content: lex(md).map(block).filter(Boolean),
      pageMargins: [56, 56, 56, 60], info: { title: name },
      defaultStyle: { fontSize: 11, lineHeight: 1.25 },
      styles: { h1: { fontSize: 22, bold: true, margin: [0, 0, 0, 10] }, h2: { fontSize: 16, bold: true, margin: [0, 14, 0, 6] },
        h3: { fontSize: 13, bold: true, margin: [0, 10, 0, 4] }, h4: { fontSize: 11.5, bold: true, margin: [0, 8, 0, 4] } },
      footer: (cur, count) => ({ text: `${cur} / ${count}`, alignment: 'center', fontSize: 8, color: '#777777' })
    };
    return new Promise((ok, fail) => { try { pdfMake.createPdf(def).getBlob(ok); } catch (e) { fail(e); } });
  }

  // ---------- Word ----------
  async function toDocx(md, name) {
    await script(CDN + 'docx@9.5.1/dist/index.iife.js');
    const D = docx, numberings = [];
    const HEAD = [null, D.HeadingLevel.HEADING_1, D.HeadingLevel.HEADING_2, D.HeadingLevel.HEADING_3, D.HeadingLevel.HEADING_4, D.HeadingLevel.HEADING_5, D.HeadingLevel.HEADING_6];
    const tr = toks => runs(toks).map(r => {
      if (r.text === '\n') return new D.TextRun({ break: 1 });
      const run = new D.TextRun({ text: r.text, bold: r.bold, italics: r.italics, strike: r.strike,
        font: r.code ? 'Consolas' : undefined, shading: r.code ? { type: D.ShadingType.CLEAR, fill: 'EEEEEE' } : undefined,
        color: r.link ? '0000EE' : undefined, underline: r.link ? {} : undefined });
      return r.link ? new D.ExternalHyperlink({ link: r.link, children: [run] }) : run;
    });
    const line = { type: D.BorderStyle.SINGLE, size: 6, color: '999999', space: 1 };
    function blocks(tokens, o = {}) {
      const out = [];
      const quote = o.quote ? { indent: { left: 400 }, border: { left: { ...line, size: 12, space: 8 } } } : {};
      for (const t of tokens) {
        if (t.type === 'heading') out.push(new D.Paragraph({ heading: HEAD[t.depth], children: tr(t.tokens), spacing: { before: 240, after: 100 } }));
        else if (t.type === 'paragraph' || t.type === 'text') out.push(new D.Paragraph({ children: tr(inlineOf(t)), spacing: { after: 120 }, ...quote, ...(o.list || {}) }));
        else if (t.type === 'list') {
          let ref;
          if (t.ordered) {
            ref = 'n' + numberings.length;
            numberings.push({ reference: ref, levels: [0, 1, 2, 3].map(l => ({ level: l, format: D.LevelFormat.DECIMAL, text: `%${l + 1}.`,
              alignment: D.AlignmentType.START, style: { paragraph: { indent: { left: 720 * (l + 1), hanging: 360 } } } })) });
          }
          const level = o.level || 0;
          for (const item of t.items) {
            let first = true;
            for (const sub of item.tokens) {
              if (sub.type === 'list') out.push(...blocks([sub], { level: level + 1 }));
              else if (sub.type === 'text' || sub.type === 'paragraph') {
                out.push(new D.Paragraph({ children: tr(inlineOf(sub)), spacing: { after: 60 },
                  ...(first ? (t.ordered ? { numbering: { reference: ref, level: Math.min(level, 3) } } : { bullet: { level: Math.min(level, 3) } }) : { indent: { left: 720 * (level + 1) } }) }));
                first = false;
              } else out.push(...blocks([sub], { level }));
            }
          }
        } else if (t.type === 'table') {
          const cell = (c, head) => new D.TableCell({ shading: head ? { type: D.ShadingType.CLEAR, fill: 'F0F0F0' } : undefined,
            margins: { top: 60, bottom: 60, left: 100, right: 100 },
            children: [new D.Paragraph({ children: runs(c.tokens).map(r => new D.TextRun({ text: r.text, bold: head || r.bold, italics: r.italics })) })] });
          out.push(new D.Table({ width: { size: 100, type: D.WidthType.PERCENTAGE },
            rows: [new D.TableRow({ tableHeader: true, children: t.header.map(c => cell(c, true)) }), ...t.rows.map(r => new D.TableRow({ children: r.map(c => cell(c, false)) }))] }));
          out.push(new D.Paragraph({ text: '', spacing: { after: 120 } }));
        } else if (t.type === 'code') {
          t.text.split('\n').forEach(l => out.push(new D.Paragraph({ children: [new D.TextRun({ text: l || ' ', font: 'Consolas', size: 18 })],
            shading: { type: D.ShadingType.CLEAR, fill: 'F4F4F4' }, spacing: { after: 0 } })));
          out.push(new D.Paragraph({ text: '', spacing: { after: 120 } }));
        } else if (t.type === 'blockquote') out.push(...blocks(t.tokens, { ...o, quote: true }));
        else if (t.type === 'hr') out.push(new D.Paragraph({ border: { bottom: line }, spacing: { after: 160 } }));
      }
      return out;
    }
    const children = blocks(lex(md));
    const doc = new D.Document({ creator: 'Nemotron Desk', title: name, numbering: { config: numberings },
      styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
      sections: [{ footers: { default: new D.Footer({ children: [new D.Paragraph({ alignment: D.AlignmentType.CENTER,
        children: [new D.TextRun({ children: [D.PageNumber.CURRENT], size: 16, color: '777777' })] })] }) }, children }] });
    return D.Packer.toBlob(doc);
  }

  // ---------- Excel ----------
  function sheetsOf(md) {
    const sheets = []; let heading = 'Sheet';
    for (const t of lex(md)) {
      if (t.type === 'heading') heading = plain(t.tokens);
      else if (t.type === 'table') sheets.push({ name: heading, rows: [t.header, ...t.rows].map(r => r.map(c => plain(c.tokens))) });
    }
    return sheets;
  }
  async function toXlsx(md) {
    await script(CDN + 'xlsx@0.18.5/dist/xlsx.full.min.js');
    const sheets = sheetsOf(md);
    if (!sheets.length) throw new Error('This document has no table, so there is nothing to put in a spreadsheet.');
    const wb = XLSX.utils.book_new(), used = new Set();
    for (const s of sheets) {
      const ws = XLSX.utils.aoa_to_sheet(s.rows.map((r, i) => r.map(v => {
        const x = v.trim();
        if (i && /^-?\d+(\.\d+)?$/.test(x)) return Number(x);
        if (i && /^=.+/.test(x)) return { t: 'n', f: x.slice(1) };
        return v;
      })));
      ws['!cols'] = s.rows[0].map((_, c) => ({ wch: Math.min(60, Math.max(8, ...s.rows.map(r => (r[c] || '').length)) + 2) }));
      let n = (s.name.replace(/[\\/?*[\]:]/g, ' ').trim() || 'Sheet').slice(0, 31), k = 2;
      while (used.has(n.toLowerCase())) n = n.slice(0, 28) + ' ' + k++;
      used.add(n.toLowerCase());
      XLSX.utils.book_append_sheet(wb, ws, n);
    }
    wb.Workbook = { CalcPr: { fullCalcOnLoad: true } };
    return new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: MIME.xlsx });
  }

  // Splits Markdown into slides: # = title slide, ## = new slide
  function slidesOf(md) {
    const slides = []; let cur = null, titled = false;
    for (const t of lex(md)) {
      if (t.type === 'heading' && (t.depth === 1 && !titled)) { titled = true; slides.push(cur = { title: plain(t.tokens), cover: true, items: [] }); }
      else if (t.type === 'heading' && t.depth <= 2) slides.push(cur = { title: plain(t.tokens), items: [] });
      else if (t.type === 'heading') (cur ||= slides[slides.push({ title: '', items: [] }) - 1]).items.push({ text: plain(t.tokens), bold: true });
      else {
        cur ||= slides[slides.push({ title: '', items: [] }) - 1];
        if (t.type === 'paragraph' || t.type === 'text') cur.items.push({ text: plain(inlineOf(t)) });
        else if (t.type === 'list') {
          const walk = (list, lvl) => list.items.forEach(i => i.tokens.forEach(s => s.type === 'list' ? walk(s, lvl + 1) : cur.items.push({ text: plain(inlineOf(s)), bullet: true, lvl })));
          walk(t, 0);
        } else if (t.type === 'table') cur.table = [t.header, ...t.rows].map((r, i) => r.map(c => ({ text: plain(c.tokens), options: { bold: i === 0, fill: i === 0 ? { color: 'EEEEEE' } : undefined } })));
        else if (t.type === 'code') cur.items.push({ text: t.text, code: true });
      }
    }
    return slides;
  }

  // ---------- PowerPoint ----------
  async function toPptx(md, name) {
    await script(CDN + 'pptxgenjs@4.0.1/dist/pptxgen.bundle.js');
    const P = new PptxGenJS(); P.layout = 'LAYOUT_WIDE'; P.title = name;
    const slides = slidesOf(md);
    const font = 'Calibri', dark = '111111';
    for (const s of slides) {
      if (s.cover) {
        const sl = P.addSlide(); sl.background = { color: '000000' };
        sl.addText(s.title, { x: .8, y: 2.3, w: 11.7, h: 1.6, fontFace: font, fontSize: 40, bold: true, color: 'FFFFFF', valign: 'middle' });
        if (s.items[0]) sl.addText(s.items.map(i => i.text).join(' · '), { x: .8, y: 4, w: 11.7, h: 1, fontFace: font, fontSize: 18, color: 'BBBBBB', valign: 'top' });
        continue;
      }
      const chunks = []; for (let i = 0; i < Math.max(s.items.length, 1); i += 7) chunks.push(s.items.slice(i, i + 7));
      chunks.forEach((items, n) => {
        const sl = P.addSlide();
        sl.addText((s.title || ' ') + (n ? ' (cont.)' : ''), { x: .6, y: .4, w: 12.1, h: .9, fontFace: font, fontSize: 28, bold: true, color: dark });
        sl.addShape(P.ShapeType.line, { x: .6, y: 1.3, w: 12.1, h: 0, line: { color: '000000', width: 1.5 } });
        if (items.length) sl.addText(items.map(i => ({ text: i.text, options: i.code ? { fontFace: 'Consolas', fontSize: 14, breakLine: true }
          : { bullet: i.bullet ? true : false, indentLevel: i.lvl || 0, bold: i.bold, breakLine: true, paraSpaceAfter: 8 } })),
          { x: .6, y: 1.5, w: 12.1, h: s.table && !n ? 2.6 : 5.4, fontFace: font, fontSize: 20, color: dark, valign: 'top' });
        if (s.table && n === chunks.length - 1) sl.addTable(s.table, { x: .6, y: items.length ? 4.2 : 1.6, w: 12.1, fontFace: font, fontSize: 14, border: { type: 'solid', color: 'CCCCCC', pt: .5 } });
      });
    }
    return P.write({ outputType: 'blob' });
  }

  // ---------- Plain formats ----------
  const csvCell = v => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  function toCsv(md) {
    const tables = lex(md).filter(t => t.type === 'table');
    if (!tables.length) throw new Error('This document has no table, so there is nothing to put in a CSV file.');
    return tables.map(t => [t.header, ...t.rows].map(r => r.map(c => csvCell(plain(c.tokens))).join(',')).join('\n')).join('\n\n') + '\n';
  }
  function toText(md) {
    const walk = (tokens, ind = '') => tokens.map(t => {
      if (t.type === 'heading') { const s = plain(t.tokens); return t.depth === 1 ? `${s.toUpperCase()}\n${'='.repeat(s.length)}` : `${s}\n${'-'.repeat(s.length)}`; }
      if (t.type === 'paragraph' || t.type === 'text') return ind + plain(inlineOf(t));
      if (t.type === 'list') return t.items.map((i, n) => i.tokens.map(s => s.type === 'list' ? walk([s], ind + '  ') : `${ind}${t.ordered ? (t.start || 1) + n + '.' : '-'} ${plain(inlineOf(s))}`).join('\n')).join('\n');
      if (t.type === 'table') return [t.header, ...t.rows].map(r => r.map(c => plain(c.tokens)).join('\t')).join('\n');
      if (t.type === 'code') return t.text;
      if (t.type === 'blockquote') return walk(t.tokens, '> ');
      if (t.type === 'hr') return '-----';
      return '';
    }).filter(Boolean).join('\n\n');
    return walk(lex(md)) + '\n';
  }
  const toHtml = (md, name) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${name.replace(/[<&]/g, '')}</title>
<style>body{max-width:760px;margin:40px auto;padding:0 20px;font:16px/1.7 Georgia,serif;color:#111}h1,h2,h3{font-family:system-ui,sans-serif;line-height:1.3}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 10px;text-align:left}th{background:#f0f0f0}
pre{background:#f5f5f5;padding:14px;overflow-x:auto;border-radius:8px}code{font-family:Consolas,monospace;font-size:.9em}blockquote{border-left:3px solid #111;margin-left:0;padding-left:14px;color:#444}</style></head>
<body>${DOMPurify.sanitize(marked.parse(md, { gfm: true }))}</body></html>`;


  // ---------- Previews ----------
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || '', textContent: text || '' });
  const colName = i => { let n = '', k = i + 1; while (k) { n = String.fromCharCode(65 + (k - 1) % 26) + n; k = Math.floor((k - 1) / 26); } return n; };
  const safe = md => DOMPurify.sanitize(marked.parse(md, { gfm: true }));

  function gridOf(rows) {
    const wrap = el('div', 'gridWrap'), t = el('table', 'grid'), head = el('tr');
    head.append(el('th'));
    (rows[0] || []).forEach((_, c) => head.append(el('th', '', colName(c))));
    t.append(head);
    rows.forEach((r, i) => { const tr = el('tr'); tr.append(el('th', '', String(i + 1))); r.forEach(v => tr.append(el('td', '', v))); t.append(tr); });
    wrap.append(t); return wrap;
  }

  async function showPreview(doc, box) {
    const f = doc.format, md = doc.body;
    box.className = 'docPreview'; box.replaceChildren();
    if (f === 'pdf') {
      doc.blob ||= await build(f, doc.name, md);
      await script(CDN + 'pdfjs-dist@3.11.174/build/pdf.min.js');
      pdfjsLib.GlobalWorkerOptions.workerSrc = CDN + 'pdfjs-dist@3.11.174/build/pdf.worker.min.js';
      const pdf = await pdfjsLib.getDocument({ data: await doc.blob.arrayBuffer(), isEvalSupported: false }).promise;
      const width = Math.min(640, box.clientWidth - 24), dpr = Math.min(2, devicePixelRatio || 1);
      for (let n = 1; n <= Math.min(pdf.numPages, 12); n++) {
        const page = await pdf.getPage(n), base = page.getViewport({ scale: 1 }), k = width / base.width;
        const vp = page.getViewport({ scale: k * dpr }), c = el('canvas', 'sheet');
        c.width = vp.width; c.height = vp.height; c.style.width = width + 'px'; c.style.height = vp.height / dpr + 'px';
        box.append(c);
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      }
      if (pdf.numPages > 12) box.append(el('p', 'more', `Showing 12 of ${pdf.numPages} pages. Download to see all.`));
    } else if (f === 'docx') {
      const p = el('div', 'sheet paper'); p.innerHTML = safe(md); box.append(p);
    } else if (f === 'pptx') {
      for (const s of slidesOf(md)) {
        const slide = el('div', 'sheet slide' + (s.cover ? ' cover' : '')), inner = el('div', 'slideIn');
        inner.append(el('h4', '', s.title));
        if (s.cover) { if (s.items[0]) inner.append(el('p', '', s.items.map(i => i.text).join(' · '))); }
        else {
          if (s.items.length) {
            const ul = el('ul');
            s.items.slice(0, 7).forEach(i => { const li = el('li', i.bullet ? 'l' + (i.lvl || 0) : 'plain', i.text); if (i.bold) li.style.fontWeight = 700; ul.append(li); });
            inner.append(ul);
          }
          if (s.table) inner.append(gridOf(s.table.map(r => r.map(c => c.text))));
        }
        slide.append(inner); box.append(slide);
      }
    } else if (f === 'xlsx' || f === 'csv') {
      const sheets = f === 'xlsx' ? sheetsOf(md) : [{ name: 'Data', rows: lex(md).filter(t => t.type === 'table').flatMap(t => [t.header, ...t.rows].map(r => r.map(c => plain(c.tokens)))) }];
      if (!sheets.length || !sheets[0].rows.length) throw new Error('No table found, so there is nothing to show.');
      const tabs = el('div', 'tabs'), holder = el('div', 'sheet gridHolder');
      const open = n => { holder.replaceChildren(gridOf(sheets[n].rows)); [...tabs.children].forEach((b, i) => b.classList.toggle('on', i === n)); };
      sheets.forEach((s, n) => { const b = el('button', '', s.name.slice(0, 24)); b.type = 'button'; b.onclick = () => open(n); tabs.append(b); });
      if (sheets.length > 1) box.append(tabs);
      box.append(holder); open(0);
    } else if (f === 'html') {
      const frame = el('iframe', 'sheet htmlFrame'); frame.setAttribute('sandbox', ''); frame.srcdoc = toHtml(md, doc.name); box.append(frame);
    } else {
      const p = el('div', 'sheet paper'); p.append(el('pre', '', f === 'txt' ? toText(md) : md)); box.append(p);
    }
  }

  async function build(format, name, md) {
    if (format === 'pdf') return toPdf(md, name);
    if (format === 'docx') return toDocx(md, name);
    if (format === 'xlsx') return toXlsx(md);
    if (format === 'pptx') return toPptx(md, name);
    const text = format === 'csv' ? toCsv(md) : format === 'txt' ? toText(md) : format === 'html' ? toHtml(md, name) : md;
    return new Blob([format === 'csv' ? '\ufeff' + text : text], { type: MIME[format] + ';charset=utf-8' });
  }

  // Finds <create_document> blocks in an answer
  function extract(md) {
    const docs = [];
    let shown = md.replace(/<create_document\s+([^>]*)>([\s\S]*?)<\/create_document>/g, (m, attrs, body) => {
      const get = k => (attrs.match(new RegExp(k + '\\s*=\\s*["“]([^"”]*)["”]')) || [])[1];
      const format = (get('format') || 'pdf').toLowerCase().replace(/^\./, '');
      docs.push({ format: FORMATS[format] ? format : 'pdf',
        name: (get('name') || 'document').replace(/\.[a-z]{2,4}$/i, '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'document',
        body: body.trim() });
      return `\n\n[[DOC${docs.length - 1}]]\n\n`;
    });
    shown = shown.replace(/<create_document[^>]*>[\s\S]*$/, '\n\n*Writing your document…*\n\n');
    return { shown, docs };
  }

  function card(doc) {
    const el = document.createElement('div'); el.className = 'docCard';
    const head = document.createElement('div'); head.className = 'docHead';
    const info = document.createElement('div'); info.className = 'docInfo';
    const title = document.createElement('strong'); title.textContent = `${doc.name}.${doc.format}`;
    const kind = document.createElement('span'); kind.textContent = FORMATS[doc.format];
    info.append(title, kind);
    const view = document.createElement('button'); view.type = 'button'; view.textContent = 'Preview';
    const get = document.createElement('button'); get.type = 'button'; get.className = 'primary'; get.textContent = 'Download';
    head.append(info, view, get);
    const preview = document.createElement('div'); preview.className = 'docPreview'; preview.hidden = true;
    view.onclick = async () => {
      preview.hidden = !preview.hidden; view.textContent = preview.hidden ? 'Preview' : 'Hide';
      if (preview.hidden || preview.dataset.ready) return;
      preview.textContent = 'Preparing preview…'; preview.className = 'docPreview note';
      try { await showPreview(doc, preview); preview.dataset.ready = '1'; }
      catch (e) { preview.textContent = e.message || 'Couldn’t make a preview.'; }
      preview.classList.remove('note');
    };
    get.onclick = async () => {
      get.disabled = true; get.textContent = 'Making…';
      try {
        const blob = doc.blob ||= await build(doc.format, doc.name, doc.body);
        const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${doc.name}.${doc.format}` });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        get.textContent = 'Download again';
      } catch (e) { alert(e.message || 'Couldn’t make the file.'); get.textContent = 'Download'; }
      get.disabled = false;
    };
    el.append(head, preview);
    return el;
  }

  return { extract, card, build };
})();
