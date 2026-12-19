import { describe, expect, it } from 'vitest';
import { isHomeLink, logoImages, siteLogoImages } from './logo-context.mjs';

// Shape of rockantenne.de, 2026-12-19: vector logo in the header, linked
// home; channel tiles with "logo" in their file names further down.
const PAGE = `<!doctype html><html><head></head><body>
<header class="l-page-header">
  <a href="/" aria-label="ROCK ANTENNE Logo - zur Startseite">
    <img class="c-mainlogo" src="/logos/station-rock-antenne/station.svg" alt="ROCK ANTENNE Logo">
  </a>
  <a href="/login"><img src="/img/user.svg" alt="Anmelden"></a>
</header>
<main>
  <a href="/webradio/oldies/"><img src="https://www.example.de/media/80er90er-oldie-logo-2000x2000.jpg" width="300" alt="Oldies"></a>
  <a href="/webradio/blues/"><img src="/media/streamlogo_blues_rock.jpg" width="300" alt="Blues Rock"></a>
  <img src="/media/hero.jpg" alt="Catalogo de verano">
</main>
<footer><a href="https://www.example.de/"><img src="/img/footer.png" class="site-logo" alt=""></a></footer>
</body></html>`;

describe('logoImages', () => {
  const imgs = logoImages(PAGE, 'https://www.example.de/');

  it('tells the header logo from images that only have logo in their file name', () => {
    expect(imgs.map((i) => [i.url.split('/').pop(), i.inHeader, i.homeLink, i.named, i.srcOnly])).toEqual([
      ['station.svg', true, true, true, false],
      ['80er90er-oldie-logo-2000x2000.jpg', false, false, false, true],
      ['streamlogo_blues_rock.jpg', false, false, false, true],
      ['footer.png', false, true, true, false],
    ]);
  });

  it('reads the width a tile declares', () => {
    expect(imgs[1].width).toBe(300);
  });
});

describe('siteLogoImages', () => {
  it('keeps what the site shows as its own logo, never a file name alone', () => {
    expect(siteLogoImages(PAGE, 'https://www.example.de/').map((i) => i.url)).toEqual([
      'https://www.example.de/logos/station-rock-antenne/station.svg',
      'https://www.example.de/img/footer.png',
    ]);
  });

  it('takes an unnamed image when it is in the header and linked home', () => {
    const html = '<header><a href="https://example.de/"><img src="/a.png"></a><a href="/shop"><img src="/b.png"></a></header>';
    expect(siteLogoImages(html, 'https://www.example.de/x').map((i) => i.url)).toEqual(['https://www.example.de/a.png']);
  });

  it('ignores data: images and an empty page', () => {
    expect(siteLogoImages('<header><a href="/"><img class="logo" src="data:image/png;base64,AA"></a></header>', 'https://x.example/')).toEqual([]);
    expect(siteLogoImages('', 'https://x.example/')).toEqual([]);
  });
});

describe('isHomeLink', () => {
  it('accepts the front page in its usual spellings, on the same site only', () => {
    const page = 'https://www.example.de/programm/';
    for (const href of ['/', 'https://example.de', 'https://www.example.de/index.html', '/de/', './../']) expect(isHomeLink(href, page)).toBe(true);
    for (const href of ['/webradio/', 'https://other.example/', '#top', '', '/login']) expect(isHomeLink(href, page)).toBe(false);
  });
});
