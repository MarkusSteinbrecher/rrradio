# UI anatomy — rrradio (web)

The names for the web app's screens, regions, components and parts, and how its tokens map to the shared roles. The shared words are defined in HQ (`~/Code/hq/ui/vocabulary.md`); this page only adds what is specific to the web app. The iOS app has its own page (`rrradio-ios/docs/ui-anatomy.md`); where both apps have the same thing, this page uses the same name.

Use it to phrase and to read change requests: `<screen> › <region> › <component> › <part>: <property> → <role or step>`.

Behaviour lives in the spec (`docs/spec/features/*.md`, "Layout" sections). Written 2026-11-27 from the code on `feat/browse-cards`. The app is one page: markup in `index.html`, behaviour in `src/main.ts`, styles in `src/style.css`. When a screen is restructured, update its table in the same change.

## Root

| Name | What it is | Code |
|---|---|---|
| top nav | The bar at the top: wordmark, section nav (desktop only), search field, toolbar | `header.topnav` |
| wordmark | The logo button; goes home | `#wordmark` |
| section nav | Browse / Favorites / Library links in the top nav, from 1024px up | `nav.topnav-nav` |
| search field | Text field with clear button | `#search-wrap`, `#search` |
| toolbar | Surprise me pill (desktop), filter button with its dot, iOS app link, Instagram link (from 1200px), Ko-fi link, settings button | `.toolbar-btn`, `#filter-btn`, `#settings-btn` |
| content | The scrolling area that shows the active screen | `main#content`, `renderContent()` |
| mini player | Pinned bar above the tab bar while a station is loaded; opens Now Playing | `#mini`, `src/render-mini.ts` |
| tab bar | Bottom switcher between Browse, Favorites and Library, below 1024px | `nav#tabbar`, `renderTabBar()` |
| Now Playing | The player screen; covers the content on a phone, sits beside it on desktop | `section#np`, `src/render-np.ts` |
| seasonal canvas | Seasonal decoration behind the content, behind Now Playing and across the mini player. Christmas (1 to 30 December): slow snow in all three. New Year (31 December to 6 January): fireworks behind the two screens, confetti across the mini player. Changes by the visitor's date. Off with Reduce Motion or the "Christmas decorations" / "New Year decorations" switch in Settings (section "Season", shown only in season). `?snow` and `?newyear` show either at any date | `canvas.snow` (`#snow-page`, `#snow-np`, `#snow-mini`), `src/season.ts`, `src/snow.ts`, `src/fireworks.ts` |
| Santa hat, sleigh | Christmas, same switch: a pixel-art hat on the wordmark, and a sleigh that crosses the top nav once a minute (no sleigh under Reduce Motion) | `.xmas-hat`, `.xmas-sleigh`, shown by `body.xmas`; styles next to the canvases in `src/style.css` |
| party hat, rocket | New Year, same switch: a party hat on the wordmark, and a rocket that crosses the top nav once a minute trailing the new year's number (no rocket under Reduce Motion) | `.ny-hat`, `.ny-rocket`, shown by `body.newyear` |

Screens are tabs of one page, not routes: `browse`, `fav`, `library` (`Tab` in `src/main.ts`). From 1024px the layout changes: the tab bar goes, the section nav appears in the top nav, and Now Playing opens next to the content.

## Browse

| Region | What it is | Code |
|---|---|---|
| discovery landing | What the content shows with no search and no filter: the sections below | `renderDiscovery()` |
| genre rail | Section "Browse by genre": one rail of genre cards | `.disc-rail`, `genreCard()` in `src/discovery-cards.ts` |
| country rail | Section "Browse by country": one rail of country cards | `.disc-rail`, `countryCard()` |
| strip | A row the server composes, such as "Live sport": section title, optional mark ("Beta", `.disc-beta`), one rail of sport or station cards. Sits where the feed says (default: after the country rail); absent with no card to show. Matching events head the text-search results the same way | `appendStrip()`, `appendStrips()`, `.feat-rail`; data: `src/strips.ts`, contract `docs/spec/contracts/browse-strips.md` |
| featured rail | Section "Featured": one rail, first the permanent "Radio without ads" card (album covers, "Ads" struck out on the tile, opens `/ad-free/`), then the highlight cards | `.feat-rail`, `adFreeCard()`, `highlightCard()` |
| browse-all section | Last rail on the page: header row with the catalog count, over a rail of station logos | `browseAllSection()`, `.disc-browse-all`, `.disc-browse-all-rail` |
| directory footer | Quiet link row below browse-all to `/genre/`, `/country/`, `/ad-free/`, `/christmas/`, `/recently-added/`, `/ios/`, and Instagram | `discoveryFooter()`, `.disc-footer` |
| sort row | Above the results: back-to-discovery button, sort button, result count, shuffle | `resultsRow()`, `.results-row`, `.results-row__back`, `.results-row__sort`, `.results-row__count` |
| station list | Search or filter results as station rows | `renderRows()`, `buildRow()` |
| ad-free page | Browse with only the "Without ads" filter on; `/ad-free/` opens it. Heading and note, results row, then station rows with the tags, the current track where known and the trailing cover-art slot. The back button leaves it | `adFreeIntro()`, `.ad-free__intro`, `armCoversOnScreen()` |
| filter sheet | Genre / Country / Quality sections, the news toggle and the "Without ads" switch (`.bf-switch`); a sheet on a phone, a popover by the filter button on desktop | `#filter-sheet`, `renderFilterSheet()` |

Discovery components and their parts:

| Component | Parts | Type and space |
|---|---|---|
| section header | title, trailing control ("Surprise me" on the genre header, below 1024px) | title: 17px bold · inset: 18 top, 20 leading and trailing, 8 bottom · `.disc-section-label`, `.disc-section-head` |
| genre card | fill (page colour, hairline border, soft shadow), artwork (three circles: hero in front, leading and trailing ones cropped by the card edges), title inside the card at the bottom leading corner; no label | title: 15% of the card side, extra bold · `.disc-genre` |
| country card | artwork (the card surface with a 2×2 collage of logo tiles; one tile with fewer than four logos; the flag with none), label under it: flag glyph + name | label: 13px semibold, emphasis one level down · gap artwork to label: space 2 · `.disc-mix` |
| highlight card | artwork panel (three album covers edge to edge, logo tile on its bottom leading corner), badge (accent dot + mono caps), title + flag glyph, blurb (two lines) | title: 17px extra bold, one line · blurb: 13px medium, emphasis two levels down · seam between covers and around the logo tile: 2px · logo tile inset: space 2 · `.feat-card` |
| sport card | fill (lighter than the page at the top, in shade behind the foot: `--card-fill-shaded`), head: badge (start time in mono caps; while on air "Live" with the accent dot in an accent-tinted pill) + sport icon in the trailing corner, title (the two teams or the event, two lines), sport + competition (one line), foot: small logo tile + station name + country flag glyph | title: 17px extra bold · sport line: 13px medium, emphasis two levels down · station: 13px semibold, emphasis one level down · icon: 28px, `src/sport-icons.ts` · 248 × 150px, padding 12px · `.sport-card` |
| strip station card | the sport card without head and sport line: text (two lines), foot: logo tile + station name + flag glyph | as the sport card · `stripStationCard()`, `.sport-card` |
| logo tile | A station logo on a white plate with rounded corners; initials when there is no logo or it fails | `.disc-tile`, `logoTile()` |
| browse-all logo | A station logo in a circle, 38px | `.disc-browse-all-logo` |

Page margin on the discovery landing is space 5 (20px); the gap between cards in a rail is space 3. The genre and country cards share one side, `--disc-card`: about 2.2 cards across a phone, 140 to 190px. Everything inside those cards is a proportion of that side.

## Station row

The one row used by Browse results, Favorites and list pages (`buildRow()`).

| Part | What it is | Code |
|---|---|---|
| artwork | The station logo in a circle, 38px; initials when there is none | `.fav`, `buildFavicon()` |
| title | Station name, with a flag glyph | `.row-name`, `.row-flag` |
| detail | Tags; a geo note when the stream is limited to a country | `.row-tags`, `.row-geo` |
| now line | The current track, where the row shows one | `.row-now` |
| trailing accessories | Equaliser while playing, add-to-list button, heart; a tick while picking stations for a list | `.eq`, `.row-addlist`, `.heart`, `.row-tick` |

Inset: 14px top and bottom, space 5 leading and trailing; gap between parts 14px; a hairline rule above each row.

The row is a `div[role=button]` with an accessible name from `stationRowLabel()` in `src/station-display.ts`: "Play FM4, Austria", "Pause …" while that station plays, "Select …" while picking stations for a list. The add-to-list button and the heart inside it keep their own names.

While a station plays, the tab title is "<station> · rrradio" (`documentTitle()` in `src/station-display.ts`); otherwise it is the title the page was served with.

## Favorites

| Region | What it is | Code |
|---|---|---|
| station list | The favourite stations as station rows, with the trailing cover-art slot | `renderContent()` (`activeTab === 'fav'`) |
| empty state | Icon, title and one line of help when there are no favourites | `emptyState()` in `src/empty.ts` |

## Library

| Region | What it is | Code |
|---|---|---|
| library home | The index of lists | `renderLibraryHome()`, `renderLibraryIndex()`, `.lists-index` |
| list row | One list: name, a strip of its stations' logos, play button, more button. Recents is a system list in the same form | `buildListIndexRow()`, `buildRecentsRow()`, `.list-item`, `.list-item__strip` |
| list page | One list's stations as station rows, under a pinned section label; an editing state removes stations | `renderListDetail()`, `.section-label--list-detail` |
| add-list sheet | Choose or create a list, in two steps when starting from a list | `#list-sheet`, `renderAddList()`, `buildStepStrip()` |

## Now Playing

| Region | What it is | Code |
|---|---|---|
| station head | Back button (phone), station logo (opens station info), station name, add-to-list and favourite buttons, then a hairline | `.np-station`, `.np-head-btn` |
| pane tabs | Album / Schedule / Lyrics switcher | `#np-pane-tabs`, `.np-pane-tab` |
| track pane | Cover, track title, artist, programme, status line, error block with "Try again" and "Report", and the open-in links | `.np-track`, `.np-error`, `.np-openin` |
| schedule pane | The station's programme list | `#np-program-pane`, `renderProgramPane()` |
| lyrics pane | Lyrics of the current track, with their source | `#np-lyrics-pane`, `renderLyricsPane()` |
| controls | Volume (desktop), previous / play / next, sleep timer with its chip | `.np-controls`, `#np-play`, `#np-sleep` |
| station info popup | Bitrate, origin, listeners, stream quality choice, stream and homepage links, "Broken station" | `#np-info` |
| report popup | Broken-station report form. With an open report for the station it becomes an addition: title "Add to your report", the "Already sent" list, "Send addition" | `#np-report`, `#np-report-sent` |

## Sheets

| Sheet | What it is | Code |
|---|---|---|
| settings sheet | Three tabs: Preferences (theme, accent colour, landing page, music services, your data, more), About, Add Station | `#settings-sheet`, `.settings-section`, `.settings-row`, `.seg` |
| filter sheet | See Browse | `#filter-sheet` |
| add-list sheet | See Library | `#list-sheet` |
| stats sheet | Retired on the web (December 2026). Listener figures live on the station dashboard at `/dashboard`, reached from the chart icon in the top nav (`#dashboard-link`) and the Station dashboard row in Settings (`#settings-dashboard`). The iOS app keeps its own stats screen. |

Shared sheet parts: `.sheet-head` (title or tabs, close button), `.sheet-body`, `.sheet-foot`, `.sheet-title`, `.sheet-lede`, `.sheet-tab`. A **segmented control** is `.seg` with `.seg__btn`.

## Other pages

Separate HTML pages with their own stylesheets, not part of the app shell: the station tracker (`station-tracker.html`, `src/tracker/`), the station dashboard at `/dashboard` (`dashboard.html`, `src/health/`), the static station and genre pages (`tools/build-station-pages.mjs`), and `public/privacy.html`.

### iOS app page (`/ios`)

`ios/index.html`, `ios/page.css`, `ios/page.js`. Uses the app's colours and the system font.

| Name | What it is | Code |
|---|---|---|
| headline | What is on now: "It's 07:37 in Port Louis. Radio Plus is on." Follows the dial | `h1#now` |
| live phone | Drawn Now Playing screen that shows the tuned station | `.phone--live` |
| tuner | Player row and dial | `.tuner` |
| player row | Play button, station name, state line, previous / next | `.readout` |
| dial › glass, needle, city label | 24-hour tape coloured by daylight; red needle in the middle; one label and dot per station | `#dial`, `.glass`, `.needle`, `.city` |
| day row | One feature: hour, name, one line, screenshot | `.day article` |
| terms list | Money, ads, account, data | `.terms dl` |
| reviews | App Store reviews, written in at build time | `.said` |

Copy on this page is plain and factual, never a slogan.

### Station intake (local only)

`tools/station-intake/page/`, served by `npm run intake -- serve`; never deployed. Uses the vendored SteinerDesign, not the app's tokens. Regions: top bar (title, decided count), tabs (To review, Problems, Add, Later, Skipped, In catalog), filters, station list. A row (`.station`) has the play button, logo, text block (name, place, what it plays, meta line with badges and links, note field) and the decision buttons, trailing; below 44rem the buttons go under the text.

## Token mapping

The web app has its own established look, not SteinerDesign. Its tokens are the custom properties at the top of `src/style.css`; they mirror the iOS `RrradioTheme` values, and each has a dark and a light value.

| Shared role | Web token |
|---|---|
| background page | `--bg` |
| background raised | `--bg-2` |
| fill hover / active | `--bg-3` |
| foreground default | `--ink` |
| foreground, lower emphasis | `--ink-2` (80%) · `--ink-3` (62%) · `--ink-4` (40%): four levels, one more than the shared three |
| border subtle | `--line` |
| border default | `--line-2` |
| accent | `--accent` (yellow in dark, green in light; user-selectable) |

`--card-fill`, `--card-shadow`, `--row-glow`, `--dial-overlay`, `--live-on` have no shared role. Faces: `--sans` (IBM Plex Sans) and `--mono` (IBM Plex Mono).

**Type.** There are no type-role tokens: sizes are raw pixel values in the stylesheet. The sizes in use, mapped to the nearest role:

| Role | Size and weight in use | Where |
|---|---|---|
| title | 17px bold | Discovery section headers, "Browse all stations" |
| headline (app's own) | 17px extra bold | Highlight card title |
| label | 13px to 15px | Row titles, control text, country card label |
| caption | 11px to 12px | Tags, helper text |
| code | 9px to 11px, mono | Counts, figures |
| eyebrow (app's own) | 9px to 10px, mono caps, tracked | `.section-label`, highlight card badge |

**Space.** There are no space tokens. The values follow the 4px scale in most places (page margin 20, card gap 12), with 14px in the station row and other odd values elsewhere.

**Radius.** No radius tokens. In use: pill (999px) for buttons and chips, 12px for logo tiles and panels, 4px for discovery cards (as on iOS).

## Where the app stands (2026-11-27)

- The discovery landing is written against this page's names and the iOS card designs. Its values are still raw pixels, since the stylesheet has no role tokens to use.
- Nothing lints the stylesheet for raw sizes. `src/style.css` uses about twenty different font sizes, several of them half pixels (9.5, 10.5, 11.5, 12.5).
- Not ported from iOS: the browse-all honeycomb, and the "All ›" action in the section headers.
- A type and space token layer, as iOS has in `RrradioTextRole` and `RrradioSpace`, would be the next step before moving more screens onto roles.
