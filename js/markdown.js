/* 轻量 Markdown 渲染：先转义 HTML，再生成安全标签，避免 XSS */
export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

function inline(text) {
  const codes = [];
  let s = String(text).replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });

  s = escapeHtml(s);

  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, href) => {
    return `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');

  s = s.replace(/\u0000(\d+)\u0000/g, (_, index) => {
    return `<code>${escapeHtml(codes[Number(index)])}</code>`;
  });

  return s.replace(/\n/g, '<br />');
}

function codeBlock(code, lang) {
  const label = lang ? String(lang).split(/\s+/)[0] : 'code';
  const encoded = encodeURIComponent(code);
  return (
    '<div class="code-block">' +
    `<div class="code-head"><span>${escapeHtml(label)}</span>` +
    `<button type="button" class="copy-code" data-code="${encoded}">复制</button></div>` +
    `<pre><code>${escapeHtml(code)}</code></pre>` +
    '</div>'
  );
}

function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isTableSeparator(line) {
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function tableHtml(headers, rows) {
  const head = headers.map((h) => `<th>${inline(h)}</th>`).join('');
  const body = rows
    .map((row) => {
      const tds = headers.map((_, i) => `<td>${inline(row[i] ?? '')}</td>`).join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');
  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

export function renderMarkdown(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let paragraph = [];
  let list = null;
  let i = 0;

  const flushParagraph = () => {
    if (paragraph.length) {
      html += `<p>${inline(paragraph.join('\n'))}</p>`;
      paragraph = [];
    }
  };

  const flushList = () => {
    if (list) {
      const items = list.items.map((item) => `<li>${inline(item)}</li>`).join('');
      html += `<${list.type}>${items}</${list.type}>`;
      list = null;
    }
  };

  while (i < lines.length) {
    const line = lines[i];

    // 围栏代码块
    const fence = line.match(/^\s*```\s*([\w.+#-]*)\s*$/);
    if (fence) {
      flushParagraph();
      flushList();
      const lang = fence[1] || '';
      const buffer = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        buffer.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      html += codeBlock(buffer.join('\n'), lang);
      continue;
    }

    // 空行
    if (!line.trim()) {
      flushParagraph();
      flushList();
      i += 1;
      continue;
    }

    // 标题
    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flushParagraph();
      flushList();
      const level = heading[1].length;
      html += `<h${level}>${inline(heading[2])}</h${level}>`;
      i += 1;
      continue;
    }

    // 分割线
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
      flushParagraph();
      flushList();
      html += '<hr />';
      i += 1;
      continue;
    }

    // 引用
    if (/^\s*>\s?/.test(line)) {
      flushParagraph();
      flushList();
      const buffer = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buffer.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      html += `<blockquote>${inline(buffer.join('\n'))}</blockquote>`;
      continue;
    }

    // 表格
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      flushParagraph();
      flushList();
      const headers = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      html += tableHtml(headers, rows);
      continue;
    }

    // 列表
    const unordered = line.match(/^\s*[-*+]\s+(.+)$/);
    const ordered = line.match(/^\s*\d{1,3}[.)]\s+(.+)$/);
    if (unordered || ordered) {
      flushParagraph();
      const type = unordered ? 'ul' : 'ol';
      if (!list || list.type !== type) {
        flushList();
        list = { type, items: [] };
      }
      list.items.push(unordered ? unordered[1] : ordered[1]);
      i += 1;
      continue;
    }

    // 列表项的续行
    if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += ' ' + line.trim();
      i += 1;
      continue;
    }

    // 普通段落
    flushList();
    paragraph.push(line);
    i += 1;
  }

  flushParagraph();
  flushList();
  return html;
}
