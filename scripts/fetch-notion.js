const https = require('https');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const ASSET_DIR = path.join(__dirname, '..', 'assets', 'notion');
const IMAGE_EXT = /^\.(png|jpe?g|gif|webp|avif|svg)$/;

const TOKEN = process.env.NOTION_TOKEN;
const ARTICLES_DB_ID = process.env.NOTION_ARTICLES_DB_ID;
const BIO_PAGE_ID = process.env.NOTION_BIO_PAGE_ID;
const PROJECTS_DB_ID = process.env.NOTION_PROJECTS_DB_ID;

const esc = s => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function notionRequest(endpoint, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'api.notion.com',
      path: `/v1/${endpoint}`,
      method,
      headers: {
        'Authorization': `Bearer ${TOKEN}`,
        'Notion-Version': '2022-06-28',
        'Content-Type': 'application/json'
      }
    };
    const req = https.request(options, res => {
      let data = '';
      res.setEncoding('utf8'); // 조각 경계에서 한글이 깨지지 않게
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(JSON.parse(data)));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

const fileUrl = f => (f?.type === 'external' ? f.external?.url : f?.file?.url) || null;

function download(url, dest, redirects = 3) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? https : http;
    client.get(url, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).href, dest, redirects - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      const tmp = dest + '.tmp';
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on('finish', () => out.close(() => { fs.renameSync(tmp, dest); resolve(); }));
      out.on('error', reject);
    }).on('error', reject);
  });
}

// Notion 파일 URL 은 1시간 뒤 만료되므로 저장소로 내려받아 고정 경로를 돌려준다.
// 같은 파일(서명 쿼리 제외 경로 동일)은 다시 받지 않는다. 실패하면 null.
async function localizeImage(url) {
  if (!url) return null;
  const clean = url.split('?')[0];
  let ext = '.jpg';
  try { const e = path.extname(new URL(clean).pathname).toLowerCase(); if (IMAGE_EXT.test(e)) ext = e; } catch { return null; }
  const name = crypto.createHash('sha1').update(clean).digest('hex').slice(0, 16) + ext;
  const dest = path.join(ASSET_DIR, name);
  if (!fs.existsSync(dest)) {
    try {
      fs.mkdirSync(ASSET_DIR, { recursive: true });
      await download(url, dest);
    } catch (err) {
      console.warn(`  ⚠ 이미지 다운로드 실패 (${err.message}): ${clean}`);
      return null;
    }
  }
  return `/assets/notion/${name}`;
}

async function localizeBlockImages(blocks) {
  for (const block of blocks || []) {
    if (block.type === 'image') block.image._local = await localizeImage(fileUrl(block.image));
    if (block._children) await localizeBlockImages(block._children);
  }
}

async function localizeCover(page) {
  const src = fileUrl(page.cover);
  return (await localizeImage(src)) || (page.cover?.type === 'external' ? src : null);
}

function richTextToHtml(richText) {
  return (richText || []).map(span => {
    if (span.type === 'equation') {
      return `<span class="math-inline">\\(${span.equation.expression}\\)</span>`;
    }
    let text = esc(span.plain_text);
    if (!text) return '';
    if (span.annotations.bold) text = `<strong>${text}</strong>`;
    if (span.annotations.italic) text = `<em>${text}</em>`;
    if (span.annotations.code) text = `<code>${text}</code>`;
    if (span.annotations.strikethrough) text = `<s>${text}</s>`;
    if (span.annotations.underline) text = `<u>${text}</u>`;
    if (span.href) text = `<a href="${esc(span.href)}" target="_blank" rel="noopener">${text}</a>`;
    return text;
  }).join('');
}

function blocksToHtml(blocks) {
  let html = '';
  let inUl = false, inOl = false;

  for (const block of blocks) {
    const type = block.type;
    if (type !== 'bulleted_list_item' && inUl) { html += '</ul>\n'; inUl = false; }
    if (type !== 'numbered_list_item' && inOl) { html += '</ol>\n'; inOl = false; }

    switch (type) {
      case 'paragraph': {
        const inner = richTextToHtml(block.paragraph.rich_text);
        html += inner ? `<p>${inner}</p>\n` : '<br>\n';
        break;
      }
      case 'heading_1':
        html += `<h1>${richTextToHtml(block.heading_1.rich_text)}</h1>\n`;
        break;
      case 'heading_2':
        html += `<h2>${richTextToHtml(block.heading_2.rich_text)}</h2>\n`;
        break;
      case 'heading_3':
        html += `<h3>${richTextToHtml(block.heading_3.rich_text)}</h3>\n`;
        break;
      case 'bulleted_list_item':
        if (!inUl) { html += '<ul>\n'; inUl = true; }
        html += `  <li>${richTextToHtml(block.bulleted_list_item.rich_text)}</li>\n`;
        break;
      case 'numbered_list_item':
        if (!inOl) { html += '<ol>\n'; inOl = true; }
        html += `  <li>${richTextToHtml(block.numbered_list_item.rich_text)}</li>\n`;
        break;
      case 'code': {
        const lang = block.code.language || '';
        const code = esc((block.code.rich_text || []).map(r => r.plain_text).join(''));
        html += `<pre><code class="lang-${lang}">${code}</code></pre>\n`;
        break;
      }
      case 'quote':
        html += `<blockquote>${richTextToHtml(block.quote.rich_text)}</blockquote>\n`;
        break;
      case 'callout': {
        const icon = block.callout.icon?.emoji || '💡';
        html += `<div class="callout">${icon} ${richTextToHtml(block.callout.rich_text)}</div>\n`;
        break;
      }
      case 'toggle': {
        const summary = richTextToHtml(block.toggle.rich_text);
        const childHtml = block._children ? blocksToHtml(block._children) : '';
        html += `<details><summary>${summary}</summary><div class="toggle-content">${childHtml}</div></details>\n`;
        break;
      }
      case 'divider':
        html += '<hr>\n';
        break;
      case 'image': {
        const imgUrl = block.image._local || fileUrl(block.image);
        const caption = (block.image.caption || []).map(r => r.plain_text).join('');
        html += `<figure><img src="${esc(imgUrl)}" alt="${esc(caption)}">`;
        if (caption) html += `<figcaption>${esc(caption)}</figcaption>`;
        html += '</figure>\n';
        break;
      }
      case 'equation': {
        const expr = block.equation.expression || '';
        html += `<div class="math-block">\\[${expr}\\]</div>\n`;
        break;
      }
      case 'table': {
        const hasColHeader = block.table.has_column_header;
        const rows = block._children || [];
        html += '<table>\n';
        rows.forEach((row, rowIdx) => {
          html += '<tr>';
          (row.table_row.cells || []).forEach(cell => {
            const tag = (hasColHeader && rowIdx === 0) ? 'th' : 'td';
            html += `<${tag}>${richTextToHtml(cell)}</${tag}>`;
          });
          html += '</tr>\n';
        });
        html += '</table>\n';
        break;
      }
      case 'table_row':
        break;
      case 'child_page': {
        const title = block.child_page.title || '';
        const childBlocks = block._children || [];
        html += `<details class="child-page"><summary>📄 ${esc(title)}</summary>`;
        if (childBlocks.length) {
          html += `<div class="child-page-content">${blocksToHtml(childBlocks)}</div>`;
        }
        html += `</details>\n`;
        break;
      }
      case 'column_list': {
        const columns = block._children || [];
        html += '<div class="column-list">';
        columns.forEach(col => {
          html += `<div class="column">${blocksToHtml(col._children || [])}</div>`;
        });
        html += '</div>\n';
        break;
      }
      case 'column':
        break;
      default:
        break;
    }
  }
  if (inUl) html += '</ul>\n';
  if (inOl) html += '</ol>\n';
  return html;
}

function generateArticlePage(article, contentHtml) {
  const dateStr = article.date
    ? (() => { const [y,m,d] = article.date.split('-'); return `${y}. ${parseInt(m)}. ${parseInt(d)}`; })()
    : '';
  const tags = article.tags.map(t => `<span class="tag">#${esc(t)}</span>`).join('');
  const isReview = article.category === 'review';
  const stars = isReview && article.rating != null
    ? `<span class="rating" aria-label="별점 ${article.rating}/5">${'★'.repeat(Math.round(article.rating))}${'☆'.repeat(5 - Math.round(article.rating))}</span>`
    : '';
  const cover = article.cover
    ? `<img class="cover${isReview ? ' poster' : ''}" src="${esc(article.cover)}" alt="">`
    : '';

  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(article.title)} | wltjdgns</title>
  <script>(function(){var t=localStorage.getItem("theme")||"dark";document.documentElement.setAttribute("data-theme",t);})();</script>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;600;800&family=IBM+Plex+Sans+KR:wght@200;400;600&family=JetBrains+Mono:wght@400;600&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/theme.css">
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css">
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js"></script>
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js" onload="renderMathInElement(document.body,{delimiters:[{left:'\\\\[',right:'\\\\]',display:true},{left:'\\\\(',right:'\\\\)',display:false}]})"></script>
  <link id="hl-dark" rel="stylesheet" href="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.9.0/build/styles/github-dark.min.css">
  <link id="hl-light" rel="stylesheet" href="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.9.0/build/styles/github.min.css" disabled>
  <script defer src="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.9.0/build/highlight.min.js" onload="hljs.highlightAll()"></script>
  <script>(function(){function pick(){var t=document.documentElement.getAttribute("data-theme")||"dark";var d=document.getElementById("hl-dark"),l=document.getElementById("hl-light");if(d)d.disabled=(t!=="dark");if(l)l.disabled=(t==="dark");}new MutationObserver(pick).observe(document.documentElement,{attributes:true,attributeFilter:["data-theme"]});document.addEventListener("DOMContentLoaded",pick);})();</script>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { background: var(--bg); color: var(--text); font-family: 'Inter', 'IBM Plex Sans KR', sans-serif; line-height: 1.8; word-break: keep-all; transition: background-color 0.3s, color 0.3s; }
    .container { max-width: 1280px; margin: 0 auto; padding: 0 3rem; }
    nav { padding: 2rem 0; border-bottom: 1px solid var(--border); margin-bottom: 4rem; display: flex; justify-content: space-between; align-items: center; position: relative; }
    .logo { font-weight: 800; font-size: 1.2rem; letter-spacing: -1px; text-decoration: none; color: var(--text); }
    .nav-right { display: flex; align-items: center; }
    .nav-toggle { display: none; background: none; border: none; color: var(--text); font-size: 1.4rem; cursor: pointer; padding: 0.2rem 0.4rem; line-height: 1; }
    .nav-links a { color: var(--gray); text-decoration: none; margin-left: 2rem; font-size: 0.9rem; transition: color 0.3s; }
    .nav-links a:hover { color: var(--text); }
    header { margin-bottom: 3rem; }
    .meta { display: flex; align-items: center; gap: 1rem; margin-bottom: 1.2rem; flex-wrap: wrap; }
    .date { font-size: 0.82rem; color: var(--gray); font-family: 'Inter'; }
    .tag { font-size: 0.72rem; padding: 0.15rem 0.6rem; border-radius: 10px; background: var(--surface); color: var(--muted); border: 1px solid var(--border-mid); }
    h1.article-title { font-size: clamp(1.8rem, 5vw, 2.8rem); font-weight: 800; line-height: 1.2; letter-spacing: -1.5px; margin-bottom: 1rem; }
    .cover { display: block; width: 100%; max-height: 420px; object-fit: cover; border-radius: 8px; margin-bottom: 2rem; }
    .cover.poster { width: 220px; max-height: none; aspect-ratio: 2 / 3; }
    .rating { color: #ff6b6b; letter-spacing: 2px; font-size: 0.95rem; }
    .divider { height: 1px; background: var(--border-subtle); margin: 3rem 0; }
    .content p { margin-bottom: 1.4rem; color: var(--content-text); font-weight: 300; }
    .content h1 { font-size: 1.8rem; font-weight: 700; margin: 2.5rem 0 1rem; letter-spacing: -1px; }
    .content h2 { font-size: 1.4rem; font-weight: 700; margin: 2rem 0 0.8rem; letter-spacing: -0.5px; border-left: 3px solid var(--accent); padding-left: 0.8rem; }
    .content h3 { font-size: 1.1rem; font-weight: 600; margin: 1.5rem 0 0.6rem; color: var(--text-soft); }
    .content ul, .content ol { margin: 0 0 1.4rem 1.5rem; color: var(--content-text); }
    .content li { margin-bottom: 0.4rem; font-weight: 300; }
    .content pre { background: var(--code-bg); border: 1px solid var(--border); border-radius: 10px; padding: 1.4rem; overflow-x: auto; margin-bottom: 1.4rem; }
    .content code { font-family: 'JetBrains Mono', 'Fira Code', monospace; font-size: 0.88rem; color: var(--accent); }
    .content pre code { color: var(--text-soft); }
    .content pre code.hljs { background: transparent; padding: 0; }
    .content blockquote { border-left: 3px solid var(--blockquote-border); padding-left: 1.2rem; color: var(--muted); font-style: italic; margin-bottom: 1.4rem; }
    .content hr { border: none; border-top: 1px solid var(--border-subtle); margin: 2rem 0; }
    .content figure { margin-bottom: 1.4rem; }
    .content img { max-width: 100%; border-radius: 10px; }
    .content figcaption { font-size: 0.8rem; color: var(--gray); text-align: center; margin-top: 0.5rem; }
    .content a { color: var(--accent); text-decoration: none; }
    .content a:hover { text-decoration: underline; }
    .content strong { font-weight: 700; color: var(--text); }
    .content .callout { background: var(--callout-bg); border: 1px solid var(--border-mid); border-radius: 10px; padding: 1rem 1.2rem; margin-bottom: 1.4rem; color: var(--content-text); }
    .content s { color: var(--gray); }
    .content details { border: 1px solid var(--border-mid); border-radius: 8px; margin-bottom: 1rem; overflow: hidden; }
    .content details summary { padding: 0.8rem 1rem; cursor: pointer; font-weight: 500; color: var(--text-soft); list-style: none; display: flex; align-items: center; gap: 0.5rem; }
    .content details summary::before { content: '▶'; font-size: 0.65rem; color: var(--accent); transition: transform 0.2s; flex-shrink: 0; }
    .content details[open] summary::before { transform: rotate(90deg); }
    .content details summary:hover { background: var(--summary-hover); }
    .content .toggle-content { padding: 0.2rem 1rem 0.8rem 2rem; border-top: 1px solid var(--border-subtle); }
    .content table { display: block; overflow-x: auto; border-collapse: collapse; margin-bottom: 1.4rem; font-size: 0.9rem; white-space: nowrap; }
    .content th, .content td { border: 1px solid var(--border-mid); padding: 0.6rem 0.8rem; text-align: left; white-space: normal; }
    .content th { background: var(--surface); font-weight: 600; color: var(--text); }
    .content td { color: var(--content-text); }
    .content details.child-page { border: 1px solid var(--border-mid); border-radius: 8px; margin-bottom: 1rem; overflow: hidden; }
    .content details.child-page summary { padding: 0.8rem 1rem; cursor: pointer; font-weight: 500; color: var(--text-soft); list-style: none; display: flex; align-items: center; gap: 0.5rem; }
    .content details.child-page summary::before { content: '▶'; font-size: 0.65rem; color: var(--accent); transition: transform 0.2s; flex-shrink: 0; }
    .content details.child-page[open] summary::before { transform: rotate(90deg); }
    .content details.child-page summary:hover { background: var(--summary-hover); }
    .content .child-page-content { padding: 0.2rem 1rem 0.8rem 2rem; border-top: 1px solid var(--border-subtle); }
    .content .column-list { display: flex; gap: 1.5rem; margin-bottom: 1.4rem; }
    .content .column { flex: 1; min-width: 0; }
    .content .math-block { overflow-x: auto; margin-bottom: 1.4rem; }
    @media (max-width: 767px) {
        .nav-toggle { display: block; }
        .nav-links {
            display: none;
            position: absolute;
            top: 100%;
            left: 0;
            right: 0;
            background: var(--card-bg);
            border-bottom: 1px solid var(--border);
            padding: 0.5rem 0;
            z-index: 100;
        }
        .nav-links.open { display: flex; flex-direction: column; }
        .nav-links a { margin-left: 0; padding: 0.9rem 1.5rem; border-bottom: 1px solid var(--border-subtle); }
        .nav-links a:last-child { border-bottom: none; }
    }
    @media (max-width: 640px) {
        .container { padding: 0 1.2rem; }
        nav { padding: 1.5rem 0; margin-bottom: 3rem; }
        .content .column-list { flex-direction: column; }
        .content pre { padding: 1rem; font-size: 0.82rem; }
        .content h1 { font-size: 1.5rem; }
        .content h2 { font-size: 1.2rem; }
        footer { flex-direction: column; gap: 0.5rem; }
    }
    @media (max-width: 480px) {
        h1.article-title { letter-spacing: -0.5px; }
        header { margin-bottom: 2rem; }
    }
    @media (min-width: 1600px) {
        .container { max-width: 1400px; padding: 0 4rem; }
    }
    footer { padding: 4rem 0; border-top: 1px solid var(--border); color: var(--muted-dark); font-size: 0.8rem; margin-top: 4rem; }
  </style>
</head>
<body>
  <div class="container">
    <nav>
      <a href="/" class="logo">wltjdgns</a>
      <div class="nav-right">
        <button class="nav-toggle" aria-label="메뉴 열기" aria-expanded="false">☰</button>
        <div class="nav-links">
          <a href="/#games">Games</a>
          <a href="/#reviews">Reviews</a>
          <a href="/#notes">Notes</a>
          <a href="/#about">About</a>
          <a href="/lab/">Lab</a>
        </div>
        <button class="theme-toggle" id="theme-toggle" aria-label="테마 변경">☀️</button>
      </div>
    </nav>
    <header>
      ${cover}
      <div class="meta">
        <span class="date">${dateStr}</span>
        ${stars}
        ${tags}
      </div>
      <h1 class="article-title">${esc(article.title)}</h1>
    </header>
    <div class="divider"></div>
    <div class="content">
      ${contentHtml || '<p style="color:var(--input-text)">내용이 없습니다.</p>'}
    </div>
    <footer>
      <p>&copy; 2026 wltjdgns</p>
    </footer>
  </div>
  <script>
    (function() {
      var toggle = document.querySelector('.nav-toggle');
      var links = document.querySelector('.nav-links');
      if (toggle && links) {
        toggle.addEventListener('click', function() {
          var isOpen = links.classList.toggle('open');
          toggle.setAttribute('aria-expanded', isOpen);
          toggle.textContent = isOpen ? '✕' : '☰';
        });
        links.querySelectorAll('a').forEach(function(a) {
          a.addEventListener('click', function() {
            links.classList.remove('open');
            toggle.setAttribute('aria-expanded', 'false');
            toggle.textContent = '☰';
          });
        });
      }
    })();
  </script>
  <script src="/scripts/theme.js"></script>
</body>
</html>`;
}

async function fetchBlocksRecursively(blockId) {
  const response = await notionRequest(`blocks/${blockId}/children`);
  if (response.object === 'error') return [];
  const blocks = response.results || [];
  for (const block of blocks) {
    if (block.has_children) {
      block._children = await fetchBlocksRecursively(block.id);
    }
  }
  return blocks;
}

async function fetchArticleBlocks(pageId) {
  return fetchBlocksRecursively(pageId);
}

const getText = p => p?.rich_text?.[0]?.plain_text || p?.title?.[0]?.plain_text || '';

function mapArticle(page) {
  const props = page.properties;
  const slug = getText(props.Slug || props.slug) || null;
  const rating = (props.Rating || props.별점)?.number;
  return {
    id: page.id,
    slug,
    title: getText(props.Name || props.제목),
    description: getText(props.Description || props.설명),
    date: (props.Date || props.날짜)?.date?.start || '',
    tags: ((props.Tags || props.태그)?.multi_select || []).map(t => t.name),
    category: (props.Category || props.분류)?.select?.name === '리뷰' ? 'review' : 'note',
    rating: typeof rating === 'number' ? rating : null,
    url: slug ? `/articles/${slug}.html` : '#'
  };
}

function mapProject(page) {
  const props = page.properties;
  const statusProp = props.상태 || props.Status;
  const tags = ((props['다중 선택'] || props.Tags || props.Stack || props.스택)?.multi_select || []).map(t => t.name);
  const status = statusProp?.status?.name || statusProp?.select?.name || '예정';
  const url = (props.URL || props.링크)?.url || null;
  // ponytail: Notion API가 가끔 Game 표시를 비워서 돌려준다(원인 미확인). 사이트 안 게임 주소이고 Live면 Game으로 본다.
  if (!tags.length && status === 'Live' && /^https:\/\/jikeho\.com\/[a-z0-9-]+\/$/.test(url || '')) tags.push('Game');
  return {
    id: page.id,
    name: getText(props.제목 || props.Name || props.이름),
    description: getText(props.한줄소개 || props.Description || props.설명),
    status,
    tags,
    url
  };
}

async function fetchArticles() {
  const response = await notionRequest(
    `databases/${ARTICLES_DB_ID}/query`,
    'POST',
    { filter: { property: 'Published', checkbox: { equals: true } } }
  );
  if (response.object === 'error') { console.error('Articles DB error:', response.message); return []; }

  const articles = [];
  for (const page of response.results || []) {
    articles.push({ ...mapArticle(page), cover: await localizeCover(page) });
  }
  return articles.sort((a, b) => (b.date > a.date ? 1 : -1));
}

async function fetchProjects() {
  const response = await notionRequest(`databases/${PROJECTS_DB_ID}/query`, 'POST', {});
  if (response.object === 'error') { console.error('Projects DB error:', response.message); return []; }
  const projects = [];
  for (const page of response.results || []) {
    const p = mapProject(page);
    if (p.name) projects.push({ ...p, cover: await localizeCover(page) });
  }
  return projects;
}

async function fetchBioBlocks() {
  const response = await notionRequest(`blocks/${BIO_PAGE_ID}/children`);
  if (response.object === 'error') { console.error('Bio page error:', response.message); return {}; }
  const sections = {};
  let currentKey = null;
  for (const block of (response.results || [])) {
    const type = block.type;
    const getText = rt => (rt || []).map(r => r.plain_text).join('');
    if (type === 'heading_2' || type === 'heading_3') {
      currentKey = getText(block[type].rich_text);
      sections[currentKey] = [];
    } else if (currentKey) {
      if (type === 'to_do') {
        const text = getText(block.to_do.rich_text);
        if (text) sections[currentKey].push({ text, checked: !!block.to_do.checked });
      } else {
        let text = '';
        if (type === 'bulleted_list_item') text = getText(block.bulleted_list_item.rich_text);
        else if (type === 'paragraph') text = getText(block.paragraph.rich_text);
        if (text) sections[currentKey].push(text);
      }
    }
  }
  return sections;
}

async function main() {
  console.log('Notion에서 데이터 가져오는 중...');
  const [articles, projects, bio] = await Promise.all([fetchArticles(), fetchProjects(), fetchBioBlocks()]);

  // 아티클 페이지 생성
  const articlesDir = path.join(__dirname, '..', 'articles');
  if (!fs.existsSync(articlesDir)) fs.mkdirSync(articlesDir, { recursive: true });

  let generatedCount = 0;
  for (const article of articles) {
    if (!article.slug) continue;
    const blocks = await fetchArticleBlocks(article.id);
    await localizeBlockImages(blocks);
    const contentHtml = blocksToHtml(blocks);
    const html = generateArticlePage(article, contentHtml);
    fs.writeFileSync(path.join(articlesDir, `${article.slug}.html`), html, 'utf8');
    generatedCount++;
    console.log(`  📄 생성: articles/${article.slug}.html`);
  }

  // content.json 저장
  const data = { articles, projects, bio, updatedAt: new Date().toISOString() };
  const dataDir = path.join(__dirname, '..', 'data');
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'content.json'), JSON.stringify(data, null, 2), 'utf8');

  console.log(`✅ 완료 — 아티클 ${articles.length}개 (페이지 ${generatedCount}개 생성), 프로젝트 ${projects.length}개`);
}

module.exports = { mapArticle, mapProject, localizeImage };

if (require.main === module) {
  main().catch(err => { console.error(err); process.exit(1); });
}
