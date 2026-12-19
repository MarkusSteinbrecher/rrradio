/**
 * Where on a page an <img> sits, for logo discovery: the image a site puts
 * in its header, linked to its own front page, is its logo — far more
 * reliably than any image that merely has "logo" in its file name (channel
 * tiles, partner walls, sponsor strips).
 *
 * Found on rockantenne.de (2026-12-19): the header carries the vector logo
 * (`<img class="c-mainlogo" src="/logos/…/station.svg">` inside
 * `<a href="/">`), and the page body carries twenty `…logo….jpg` tiles for
 * other channels. Pure string work, no DOM — unit-tested in
 * logo-context.test.mjs. Shared by logo-fill.mjs (rule 9) and
 * scrape-logos.mjs.
 */

const attr = (tag, name) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : '';
};

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#x2F;/gi, '/').replace(/&#47;/g, '/');

/** "logo" as a word of its own, or behind a usual prefix (mainlogo,
 *  site-logo, streamlogo) — never "catalogo", "dialogo" or "logout". */
const LOGO_WORD = /(?:^|[^a-z])(?:(?:(?:main|site|header|head|brand|nav|navbar|top|station|sender|radio|app|page|custom|company|stream)[-_]?)?logos?|brand|signet|wordmark)(?:[^a-z]|$)/i;

function absolute(href, base) {
  if (!href || /^(data|javascript|blob):/i.test(href)) return null;
  try {
    return new URL(decode(href), base).href;
  } catch {
    return null;
  }
}

/** Does this link lead to the site's own front page? */
export function isHomeLink(href, pageUrl) {
  if (!href || href.startsWith('#')) return false;
  let target;
  let page;
  try {
    target = new URL(decode(href), pageUrl);
    page = new URL(pageUrl);
  } catch {
    return false;
  }
  const host = (h) => h.toLowerCase().replace(/^www\d*\./, '');
  if (host(target.hostname) !== host(page.hostname)) return false;
  return /^\/?(?:index\.[a-z]+|home\/?|[a-z]{2}(?:-[a-z]{2})?\/?)?$/i.test(target.pathname);
}

function ranges(html, re) {
  const out = [];
  for (const m of html.matchAll(re)) out.push([m.index, m.index + m[0].length]);
  return out;
}

const within = (list, i) => list.some(([a, b]) => i >= a && i < b);

/** The link an image at `index` sits in, if it is still open there. */
function enclosingLink(html, index) {
  const from = Math.max(0, index - 800);
  const before = html.slice(from, index);
  const open = before.lastIndexOf('<a');
  if (open < 0 || before.lastIndexOf('</a') > open) return '';
  const end = before.indexOf('>', open);
  return end < 0 ? '' : before.slice(open, end + 1);
}

/**
 * Every <img> that may be the site's logo, with what speaks for it.
 *
 * @param {string} html
 * @param {string} pageUrl the URL the page was served from
 * @returns {Array<{url: string, alt: string, width: number, height: number,
 *                  inHeader: boolean, homeLink: boolean, named: boolean, srcOnly: boolean}>}
 *   `named`: its class, id, alt, title or its link says logo.
 *   `srcOnly`: only the file name does.
 */
export function logoImages(html, pageUrl) {
  const page = String(html ?? '');
  const baseHref = attr((/<base[^>]+>/i.exec(page) ?? [''])[0], 'href');
  const base = absolute(baseHref, pageUrl) ?? pageUrl;
  const headers = ranges(page, /<header\b[^>]*>[\s\S]*?<\/header>/gi);
  const out = [];
  for (const m of page.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src = attr(tag, 'src') || attr(tag, 'data-src') || attr(tag, 'data-lazy-src');
    const url = absolute(src, base);
    if (!url) continue;
    const link = enclosingLink(page, m.index);
    const said = [attr(tag, 'class'), attr(tag, 'id'), attr(tag, 'alt'), attr(tag, 'title'), attr(tag, 'aria-label'), attr(link, 'class'), attr(link, 'id'), attr(link, 'aria-label'), attr(link, 'title')].join(' ');
    const named = LOGO_WORD.test(said);
    const srcOnly = !named && LOGO_WORD.test(src);
    const inHeader = within(headers, m.index);
    const homeLink = isHomeLink(attr(link, 'href'), pageUrl);
    if (!named && !srcOnly && !(inHeader && homeLink)) continue;
    out.push({
      url,
      alt: attr(tag, 'alt'),
      width: Number(attr(tag, 'width')) || 0,
      height: Number(attr(tag, 'height')) || 0,
      inHeader,
      homeLink,
      named,
      srcOnly,
    });
  }
  return out;
}

/**
 * The image(s) a site shows as its own logo: in the header or linked to the
 * front page, and called a logo (or both in the header and linked home).
 * A file name alone is never enough.
 */
export function siteLogoImages(html, pageUrl) {
  const seen = new Set();
  return logoImages(html, pageUrl).filter((img) => {
    const placed = img.inHeader || img.homeLink;
    if (!placed || img.srcOnly || !(img.named || (img.inHeader && img.homeLink))) return false;
    if (seen.has(img.url)) return false;
    seen.add(img.url);
    return true;
  });
}
