import type { Plugin } from "vite";

type Edit = [pattern: RegExp, replacement: string];

/** Modules of `@vot.js` that only talk to Yandex services. */
const REMOVED_MODULES =
  /@vot\.js\/(?:ext\/dist\/helpers\/(?:yandexdisk|kinopoisk)|shared\/dist\/(?:protos\/yandex|utils\/kinopoisk))\.js$/u;

const SITE_ENTRY = (host: string): Edit => [
  new RegExp(
    `    \\{\\n        host: CoreVideoService\\.${host},\\n[\\s\\S]*?\\n    \\},\\n`,
    "u",
  ),
  "",
];

/** Mentions of the removed modules in the ones that stay. */
const EDITS: Record<string, Edit[]> = {
  "ext/dist/data/sites.js": [
    [/^import \{[^}]*\} from "@vot\.js\/shared\/utils\/kinopoisk";\n/mu, ""],
    SITE_ENTRY("yandexdisk"),
    SITE_ENTRY("kinopoisk"),
  ],
  "ext/dist/helpers/index.js": [
    [/^(?:import|export \*).*"\.\/(?:yandexdisk|kinopoisk)\.js";\n/gmu, ""],
    [/^ *\[CoreVideoService\.(?:yandexdisk|kinopoisk)\]: .*\n/gmu, ""],
  ],
  "core/dist/types/service.js": [
    [/^ *VideoService\["(?:yandexdisk|kinopoisk)"\].*\n/gmu, ""],
  ],
  "shared/dist/index.js": [[/^export \* as protos .*\n/mu, ""]],
  "shared/dist/data/config.js": [
    [
      /^ *(?:host|hostWorker|mediaProxy|userAgent|componentVersion|chromiumRevision|hmac): .*\n/gmu,
      "",
    ],
  ],
  // Weverse needs the generic HMAC helper from this file
  "shared/dist/secure.js": [
    [/^import config from .*\n/mu, ""],
    [/^const \{ componentVersion, chromiumRevision \} = config;\n/mu, ""],
    [
      /^export async function getSignature[\s\S]*?(?=^\/\/ hmac sha1 for weverse$)/mu,
      "",
    ],
    [/^export const browserSecHeaders = \{[\s\S]*?^\};\n/mu, ""],
  ],
  "shared/dist/utils/utils.js": [
    [
      /options = \{\n *headers: \{\n *"User-Agent": config\.userAgent,\n *\},\n\}/u,
      "options = {}",
    ],
    // The proxy let the Yandex server download the video; the browser does not need it
    [
      /^export function proxyMedia\([\s\S]*?^\}\n/mu,
      "export function proxyMedia(url) {\n    return String(url);\n}\n",
    ],
    [/^import config from .*\n/mu, ""],
  ],
};

/**
 * `@vot.js` was written around the Yandex translation service. This build does
 * not use it, so its hosts, keys and site helpers are left out of the bundle.
 */
export function withoutYandex(): Plugin {
  return {
    name: "vot:without-yandex",
    enforce: "pre",
    transform(code, id) {
      const path = id.replace(/\\/gu, "/").split("?")[0];
      if (REMOVED_MODULES.test(path)) {
        this.error(`${path} must not get into the bundle`);
      }
      const file = Object.keys(EDITS).find((name) =>
        path.endsWith(`/@vot.js/${name}`),
      );
      if (!file) return null;

      let result = code.replace(/\r\n/gu, "\n");
      for (const [pattern, replacement] of EDITS[file]) {
        const next = result.replace(pattern, replacement);
        if (next === result) {
          this.error(`${file} has changed: ${pattern} no longer matches`);
        }
        result = next;
      }
      return { code: result, map: null };
    },
  };
}
