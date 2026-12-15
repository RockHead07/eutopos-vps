# Icon sources

| File | Source | License |
|---|---|---|
| `logo.svg` | eutopos logo, traced from the project's own artwork | Same as this repository (AGPL-3.0) |
| `token.svg` | "Token" icon made by [Delapouite](https://delapouite.com), from [game-icons.net](https://game-icons.net/1x1/delapouite/token.html), recolored to `currentColor`, background removed | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) |
| All other `*.svg` | [SVG Repo](https://www.svgrepo.com/), recolored to `currentColor`, size attributes and comments removed | ⚠️ Not yet recorded per icon. SVG Repo lists each icon with its own open license (for example CC0, MIT, or CC BY 4.0, which requires attribution). Record the icon page URL and license for each file here; add attribution where the license requires it |

Used through `web/lib/Icon.tsx` (CSS mask, so each icon takes the text color). `web/app/icon.png` (1600 px, the project's own logo artwork) is the favicon.

The reconstruction pipeline uses animated icons from the npm package [@animateicons/react](https://www.npmjs.com/package/@animateicons/react) (MIT), based on [Lucide](https://lucide.dev/license) (ISC).
