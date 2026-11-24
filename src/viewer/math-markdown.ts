import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import katex from 'katex';
import { Marked } from 'marked';

const requireFromHere = createRequire(import.meta.url);
const EXPLICIT_ANCHOR_HTML_RE = /\s*\{#([a-zA-Z][a-zA-Z0-9_-]*)\}\s*$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const WOFF2_URL_RE = /url\(fonts\/([A-Za-z0-9_.-]+\.woff2)\)/g;
const FALLBACK_FONT_RE = /,url\(fonts\/[^)]+\.(?:woff|ttf)\)\s*format\(["'](?:woff|truetype)["']\)/g;

let cachedKatexCss: string | undefined;

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function isSafeHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.startsWith('#') || trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return true;
  }
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (schemeMatch === null) {
    return true;
  }
  const scheme = (schemeMatch[1] ?? '').toLowerCase();
  return scheme === 'http' || scheme === 'https' || scheme === 'mailto';
}

function renderKatex(tex: string, displayMode: boolean): string {
  return katex.renderToString(tex, {
    displayMode,
    throwOnError: false,
    strict: 'ignore',
  });
}

function findCodeSpanEnd(src: string, openIdx: number): { readonly end: number; readonly content: string } | undefined {
  let tickCount = 0;
  while (openIdx + tickCount < src.length && src[openIdx + tickCount] === '`') {
    tickCount += 1;
  }
  let idx = openIdx + tickCount;
  while (idx < src.length) {
    if (src[idx] !== '`') {
      idx += 1;
      continue;
    }
    let closeCount = 0;
    while (idx + closeCount < src.length && src[idx + closeCount] === '`') {
      closeCount += 1;
    }
    if (closeCount === tickCount) {
      let content = src.slice(openIdx + tickCount, idx);
      if (content.length >= 2 && content.startsWith(' ') && content.endsWith(' ') && content.trim().length > 0) {
        content = content.slice(1, -1);
      }
      return { end: idx + closeCount, content };
    }
    idx += closeCount;
  }
  return undefined;
}

function findDisplayMathEnd(src: string, openIdx: number): number | undefined {
  let idx = openIdx + 2;
  while (idx + 1 < src.length) {
    if (src[idx] === '\\') {
      idx += 2;
      continue;
    }
    if (src[idx] === '$' && src[idx + 1] === '$') {
      if (src.slice(openIdx + 2, idx).trim().length === 0) {
        return undefined;
      }
      return idx;
    }
    idx += 1;
  }
  return undefined;
}

function findInlineMathEnd(src: string, openIdx: number): number | undefined {
  const nextChar = src[openIdx + 1];
  if (nextChar === undefined || nextChar === '$' || /\s/.test(nextChar)) {
    return undefined;
  }
  let idx = openIdx + 1;
  while (idx < src.length) {
    const ch = src[idx];
    if (ch === '\\') {
      idx += 2;
      continue;
    }
    if (ch === '\n' && src[idx + 1] === '\n') {
      return undefined;
    }
    if (ch === '$') {
      const prevChar = src[idx - 1];
      const afterChar = src[idx + 1];
      if (prevChar !== undefined && !/\s/.test(prevChar) && (afterChar === undefined || !/[0-9]/.test(afterChar))) {
        return idx;
      }
    }
    idx += 1;
  }
  return undefined;
}

export function renderInlineMath(text: string): string {
  const out: string[] = [];
  let plainStart = 0;
  let idx = 0;

  const flushPlain = (end: number): void => {
    if (end > plainStart) {
      out.push(escapeHtml(text.slice(plainStart, end)));
    }
  };

  while (idx < text.length) {
    const ch = text[idx];
    if (ch === '\\' && text[idx + 1] === '$') {
      flushPlain(idx);
      out.push('$');
      idx += 2;
      plainStart = idx;
      continue;
    }
    if (ch === '`') {
      const span = findCodeSpanEnd(text, idx);
      if (span !== undefined) {
        flushPlain(idx);
        out.push(`<code>${escapeHtml(span.content)}</code>`);
        idx = span.end;
        plainStart = idx;
        continue;
      }
    }
    if (ch === '$' && text[idx + 1] === '$') {
      const end = findDisplayMathEnd(text, idx);
      if (end !== undefined) {
        flushPlain(idx);
        out.push(renderKatex(text.slice(idx + 2, end).trim(), true));
        idx = end + 2;
        plainStart = idx;
        continue;
      }
    }
    if (ch === '$') {
      const end = findInlineMathEnd(text, idx);
      if (end !== undefined) {
        flushPlain(idx);
        out.push(renderKatex(text.slice(idx + 1, end), false));
        idx = end + 1;
        plainStart = idx;
        continue;
      }
    }
    idx += 1;
  }

  flushPlain(text.length);
  return out.join('');
}

const markdownRenderer = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html({ text }) {
      return escapeHtml(text);
    },
    heading({ tokens, depth }) {
      const rendered = this.parser.parseInline(tokens);
      const anchorMatch = EXPLICIT_ANCHOR_HTML_RE.exec(rendered);
      const cleanHeading = anchorMatch !== null ? rendered.slice(0, anchorMatch.index).trim() : rendered;
      const slugAttr = anchorMatch?.[1] !== undefined ? ` data-section="${escapeHtml(anchorMatch[1])}"` : '';
      return `<h${depth}${slugAttr}>${cleanHeading}</h${depth}>\n`;
    },
    link({ href, title, tokens }) {
      const label = this.parser.parseInline(tokens);
      if (!isSafeHref(href)) {
        return label;
      }
      const titleAttr = title !== null && title !== undefined && title.length > 0 ? ` title="${escapeHtml(title)}"` : '';
      return `<a href="${escapeHtml(href)}"${titleAttr} rel="noopener noreferrer">${label}</a>`;
    },
    image({ href, title, text }) {
      if (!isSafeHref(href)) {
        return escapeHtml(text);
      }
      const titleAttr = title !== null && title !== undefined && title.length > 0 ? ` title="${escapeHtml(title)}"` : '';
      return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}"${titleAttr}>`;
    },
  },
});

interface MathSlot {
  readonly html: string;
  readonly display: boolean;
}

export function renderMathMarkdown(markdown: string): string {
  const normalized = markdown.replaceAll('\r\n', '\n');
  if (normalized.trim().length === 0) {
    return '';
  }

  let sentinel = '\uE000PMMATH';
  while (normalized.includes(sentinel)) {
    sentinel += 'X';
  }

  const slots: MathSlot[] = [];
  const out: string[] = [];
  let fence: { readonly char: string; readonly len: number } | undefined;
  let idx = 0;

  while (idx < normalized.length) {
    const atLineStart = idx === 0 || normalized[idx - 1] === '\n';
    if (atLineStart) {
      const nlIdx = normalized.indexOf('\n', idx);
      const lineEnd = nlIdx === -1 ? normalized.length : nlIdx + 1;
      const line = normalized.slice(idx, lineEnd);

      if (fence !== undefined) {
        out.push(line);
        const closeRe = new RegExp(`^ {0,3}${fence.char}{${fence.len},}[ \\t]*\\n?$`);
        if (closeRe.test(line)) {
          fence = undefined;
        }
        idx = lineEnd;
        continue;
      }

      const openMatch = FENCE_OPEN_RE.exec(line);
      if (openMatch?.[1] !== undefined) {
        fence = { char: openMatch[1][0] ?? '`', len: openMatch[1].length };
        out.push(line);
        idx = lineEnd;
        continue;
      }
    }

    const ch = normalized[idx];
    if (ch === '\\' && normalized[idx + 1] === '$') {
      out.push('\\$');
      idx += 2;
      continue;
    }
    if (ch === '`') {
      const span = findCodeSpanEnd(normalized, idx);
      if (span !== undefined) {
        out.push(normalized.slice(idx, span.end));
        idx = span.end;
        continue;
      }
    }
    if (ch === '$' && normalized[idx + 1] === '$') {
      const end = findDisplayMathEnd(normalized, idx);
      if (end !== undefined) {
        const slotIndex = slots.length;
        slots.push({ html: renderKatex(normalized.slice(idx + 2, end).trim(), true), display: true });
        out.push(`${sentinel}${slotIndex}\uE001`);
        idx = end + 2;
        continue;
      }
    }
    if (ch === '$') {
      const end = findInlineMathEnd(normalized, idx);
      if (end !== undefined) {
        const slotIndex = slots.length;
        slots.push({ html: renderKatex(normalized.slice(idx + 1, end), false), display: false });
        out.push(`${sentinel}${slotIndex}\uE001`);
        idx = end + 1;
        continue;
      }
    }
    out.push(ch ?? '');
    idx += 1;
  }

  let html = markdownRenderer.parse(out.join(''), { async: false });
  if (slots.length === 0) {
    return html;
  }

  const escapedSentinel = sentinel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const displayParaRe = new RegExp(`<p>${escapedSentinel}(\\d+)\uE001</p>`, 'g');
  html = html.replace(displayParaRe, (full, rawIdx: string) => {
    const slot = slots[Number(rawIdx)];
    if (slot === undefined || !slot.display) {
      return full;
    }
    return `<div class="pm-math-display">${slot.html}</div>`;
  });

  const tokenRe = new RegExp(`${escapedSentinel}(\\d+)\uE001`, 'g');
  return html.replace(tokenRe, (_full, rawIdx: string) => slots[Number(rawIdx)]?.html ?? '');
}

export async function loadInlinedKatexCss(): Promise<string> {
  if (cachedKatexCss !== undefined) {
    return cachedKatexCss;
  }

  const cssPath = requireFromHere.resolve('katex/dist/katex.min.css');
  const distDir = path.dirname(cssPath);
  const rawCss = await fs.readFile(cssPath, 'utf8');

  const fontNames = new Set<string>();
  for (const match of rawCss.matchAll(WOFF2_URL_RE)) {
    if (match[1] !== undefined) {
      fontNames.add(match[1]);
    }
  }

  const fontEntries = await Promise.all(
    [...fontNames].map(async (fontName) => {
      const fontBytes = await fs.readFile(path.join(distDir, 'fonts', fontName));
      return [fontName, `data:font/woff2;base64,${fontBytes.toString('base64')}`] as const;
    }),
  );
  const fontUriByName = new Map<string, string>(fontEntries);

  const inlined = rawCss
    .replace(FALLBACK_FONT_RE, '')
    .replace(WOFF2_URL_RE, (full, fontName: string) => {
      const uri = fontUriByName.get(fontName);
      return uri !== undefined ? `url(${uri})` : full;
    });

  cachedKatexCss = inlined;
  return inlined;
}
