# Device catalogue artwork

This directory contains original illustrations created with the built-in imagegen
tool. They represent each model for identification in STF. The wallpapers are
illustrative and the dimensions are approximate.
The generation, background extraction and finish prompts are in `prompts.json`.
It retains the original front-reference prompts used to create the active pairs.
These project assets are supplied under the repository's Apache-2.0 license.

| Model | Hardware identifiers | Asset |
| --- | --- | --- |
| iPhone 16 Plus | Apple / iOS / iPhone17,4 | iphone-16-plus-v2.webp |
| iPhone 13 Pro | Apple / iOS / iPhone14,2 | iphone-13-pro-v2.webp |
| iPhone 14 Plus | Apple / iOS / iPhone14,8 | iphone-14-plus-v2.webp |
| Galaxy A55 5G | Samsung / Android / SM-A556E | galaxy-a55-v2.webp |
| Galaxy Z Fold4 (closed) | Samsung / Android / SM-F936B | galaxy-z-fold4-v2.webp |
| Mi A2 | Xiaomi / Android / Mi A2 | mi-a2-v2.webp |
| Mi Pad (white, first generation) | Xiaomi / Android / MI PAD, products mocha and lineage_mocha | mi-pad-v1.webp |
| Redmi Note 13 | Xiaomi or Redmi / Android / 23124RA7EO; product sapphiren | redmi-note-13-v2.webp |
| Huawei nova 12i | Huawei / Android / CTR-L81; product HWCTRN-Q | huawei-nova-12i-v2.webp |
| CMF Phone 2 Pro | Nothing, CMF or CMF by Nothing / Android / A001, product Galaga | cmf-phone-2-pro-v2.webp |
| Redmi Note 10 Pro | Xiaomi or Redmi / Android / M2101K6G, products sweet and lineage_sweet | redmi-note-10-pro-v2.webp |
| Nexus 4 | LGE, LG or LG Electronics / Android / Nexus 4, products occam and mako | nexus-4-v1.webp |

Regional variants are added explicitly; the resolver does not guess a nearby
model from a partial identifier. Both A55 variants use the same artwork.
Finishes are representative model defaults (gold 13 Pro, black 14 Plus/16 Plus),
not automatic per-unit color detection.

Each illustration pairs the front on the left with the rear on the right at
all three sizes. Cards use a 104 px photo area; table/toolbar icons reserve
36 × 24 CSS pixels. The transparent background supports light and dark themes.

## Serving and maintenance

`lib/util/device-catalog.ts` checks the model before looking up product aliases.
It skips an alias if `@devicefarmer/stf-device-db` identifies the model as a
different phone. The catalogue updates default images and older versions of the
same artwork while preserving custom images, hardware identifiers and measurements.
Unknown devices use the transparent `generic-phone-v1.svg`.

The app serves this directory first at `/static/app/devices`. Any other image is
an SVG that `@devicefarmer/stf-device-db` draws from the device's brand, name and
display metrics. The API and WebSocket services must run the catalogue
revision as well as the app so initial lists and live updates agree. No remote
image host is contacted at runtime.

Each WebP preserves alpha and is stored at three resolutions: `icon/x24` (48 px
canvas height), `icon/x120` (240 px) and `photo/x800` (800 px). The smaller two
support high-density screens. The SVG generic is shared at all three paths.
The filenames are versioned because static responses are cached for 30 days.
On artwork changes, increment the filename version and update the catalogue.

For a new model, add exact manufacturer/platform/model or explicit product
aliases, all three image sizes and provenance/prompt information. Run the unit
and component suites, check the packed npm artifact includes the assets, and
inspect the image on both light and dark backgrounds. A failed image request
falls back through the shared `DeviceImage` component.
