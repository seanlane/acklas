# Third-party notices

The Acklas code is licensed under the [GNU Affero General Public License v3.0](LICENSE). The files below contain or derive from other people's work. That license does not replace their terms, which are listed here.

Packages installed by npm, Go and uv are not copied into this repository. Each one has its own license.

## Map boundaries and shapes

- `data/source-geojson/*.geojson`
- `frontend/public/simplified-*.geojson`
- `frontend/public/territory-centers.json`

These contain information from [OpenStreetMap](https://www.openstreetmap.org/copyright), mostly through [Overture Maps](https://docs.overturemaps.org/attribution/), and are made available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/) (ODbL).

© OpenStreetMap contributors, Overture Maps Foundation.

Features whose `primary_source` is `geoBoundaries` come from [geoBoundaries](https://www.geoboundaries.org/), also through Overture Maps, and need its attribution (CC BY 4.0). The shapes have been simplified and edited for the game.

## Country facts

- `frontend/public/territory-facts-countries.json`

- Language names come from [mledoze/countries](https://github.com/mledoze/countries), under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
- Population figures come from the [World Bank](https://data.worldbank.org/indicator/SP.POP.TOTL) (`SP.POP.TOTL`), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Areas are calculated from the boundaries above.

## Cloudflare locations

- `data/cloudflare_dc_colos.json`
- `frontend/public/colo-points.geojson`
- Location details in `frontend/public/simplified-fixed-colo.geojson`

Most of this comes from [Netrvin/cloudflare-colo-list](https://github.com/Netrvin/cloudflare-colo-list), Copyright (c) 2022 131, under the [MIT License](#mit-license).

Gaps are filled from the public API of [Cloudflare Tools](https://cloudflare.manfredi.io/) by Matteo Manfredi. That site does not state a license for its data.

## Map icons

- `frontend/public/sprites/`

Copied from [protomaps/basemaps-assets](https://github.com/protomaps/basemaps-assets) (`sprites/v4`). They derive from [tangrams/icons](https://github.com/tangrams/icons), Copyright (c) 2017 Mapzen, under the [MIT License](#mit-license).

## Fonts

- `claim-worker/src/formats/fonts/IBMPlexSansCondensed-*.ttf`: SIL Open Font License 1.1, see [OFL-IBM-Plex.txt](claim-worker/src/formats/fonts/OFL-IBM-Plex.txt)
- `claim-worker/src/formats/fonts/Jost-Bold.ttf`: SIL Open Font License 1.1, see [OFL-Jost.txt](claim-worker/src/formats/fonts/OFL-Jost.txt)

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
