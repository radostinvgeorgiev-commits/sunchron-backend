function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toMarkdown({ title, sections }) {
  let md = `# ${title || 'Документ'}\n\n`;
  for (const s of sections) {
    if (s.heading) md += `## ${s.heading}\n\n`;
    if (s.body) md += `${s.body}\n\n`;
  }
  return md.trim() + '\n';
}

function toHtml({ title, sections }) {
  const safeTitle = escapeHtml(title || 'Документ');
  let body = '';
  for (const s of sections) {
    if (s.heading) body += `<h2>${escapeHtml(s.heading)}</h2>\n`;
    if (s.body) body += `<p>${escapeHtml(s.body).replace(/\n/g, '<br>')}</p>\n`;
  }
  return `<!DOCTYPE html>
<html lang="bg">
<head>
  <meta charset="utf-8">
  <title>${safeTitle}</title>
  <style>body{font-family:system-ui,sans-serif;max-width:800px;margin:2rem auto;line-height:1.6}h1,h2{margin-top:1.5em}</style>
</head>
<body>
  <h1>${safeTitle}</h1>
  ${body}
</body>
</html>`;
}

export function exportCanvasDocument({ title = 'Документ', sections = [], format = 'markdown' } = {}) {
  if (!Array.isArray(sections)) {
    throw new Error('sections must be an array');
  }

  const safeTitle = String(title).replace(/[^\wа-яА-Я0-9\s-]/g, '').trim() || 'document';
  const filenameBase = safeTitle.toLowerCase().replace(/\s+/g, '-');

  if (format === 'html') {
    return {
      filename: `${filenameBase}.html`,
      mimeType: 'text/html; charset=utf-8',
      content: toHtml({ title, sections })
    };
  }

  // default markdown
  return {
    filename: `${filenameBase}.md`,
    mimeType: 'text/markdown; charset=utf-8',
    content: toMarkdown({ title, sections })
  };
}
