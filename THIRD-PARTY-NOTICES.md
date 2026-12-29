# Üçüncü taraf yazılımlar

Bu dosyayı `node scripts/notices.mjs` üretir; elle değiştirmeyin.

ATC Server'ın kendi kodu [MIT lisanslıdır](LICENSE). Aşağıdaki yazılımlar başkalarınındır ve kendi lisanslarıyla gelir. Sürüm paketi onları içermez: kurulum her birini kendi kaynağından indirir ve npm paketlerinin lisans metinleri `/opt/atc-server/current/node_modules/<paket>/` altında durur.

## pm2 (AGPL-3.0)

Node uygulamalarını çalıştıran süreç yöneticisi [pm2](https://github.com/Unitech/pm2) GNU Affero Genel Kamu Lisansı 3.0 ile dağıtılır. Değiştirilmeden, npm'deki haliyle kullanılır. Uygulamaları ayrı bir süreçte çalıştırır; o süreçle konuşan pm2 kitaplığı ise root ajanının kendi sürecine yüklenir. Kaynak kodu yukarıdaki adrestedir. ATC Server'ı değiştirip başkalarına dağıtacak ya da hizmet olarak sunacaksanız bu lisansın koşullarını ayrıca değerlendirin.

## Kurulumun indirdiği programlar

| Program | Lisans | Kaynak |
| --- | --- | --- |
| Node.js | MIT | https://github.com/nodejs/node |
| Caddy | Apache-2.0 | https://github.com/caddyserver/caddy |
| Koruma bileşeni (istek sınırı ya da WAF açılınca): Caddy, [Coraza](https://github.com/corazawaf/coraza-caddy), [caddy-ratelimit](https://github.com/mholt/caddy-ratelimit) ve [OWASP Core Rule Set](https://github.com/coreruleset/coreruleset) | Apache-2.0 | Derlemesi `caddy/` klasöründedir; bütün parçalarının lisans metinleri [sürüm dosyalarında](https://github.com/alitalipcalikoglu/atc-server/releases) |
| restic | BSD-2-Clause | https://github.com/restic/restic |
| rclone (uzak disk eklenince) | MIT | https://github.com/rclone/rclone |

Docker, veritabanları ve mağazadaki uygulamalar yalnız siz kurduğunuzda indirilir ve kendi lisanslarına tabidir.

## Depodaki kopyalar

`src/lib/components/ui` klasöründeki bileşenler [shadcn-svelte](https://github.com/huntabyte/shadcn-svelte) projesinden (MIT) alınmıştır.

## npm paketleri

Derleme ve test için kullanılanlar dahildir.

### MIT

@cacheable/memory, @cacheable/utils, @codemirror/autocomplete, @codemirror/commands, @codemirror/lang-yaml, @codemirror/language, @codemirror/state, @codemirror/streamparser, @codemirror/view, @dagrejs/dagre, @dagrejs/graphlib, @emnapi/core, @emnapi/runtime, @emnapi/wasi-threads, @epic-web/invariant, @esbuild-kit/core-utils, @esbuild-kit/esm-loader, @esbuild/aix-ppc64, @esbuild/android-arm, @esbuild/android-arm64, @esbuild/android-x64, @esbuild/darwin-arm64, @esbuild/darwin-x64, @esbuild/freebsd-arm64, @esbuild/freebsd-x64, @esbuild/linux-arm, @esbuild/linux-arm64, @esbuild/linux-ia32, @esbuild/linux-loong64, @esbuild/linux-mips64el, @esbuild/linux-ppc64, @esbuild/linux-riscv64, @esbuild/linux-s390x, @esbuild/linux-x64, @esbuild/netbsd-arm64, @esbuild/netbsd-x64, @esbuild/openbsd-arm64, @esbuild/openbsd-x64, @esbuild/openharmony-arm64, @esbuild/sunos-x64, @esbuild/win32-arm64, @esbuild/win32-ia32, @esbuild/win32-x64, @eslint-community/eslint-utils, @eslint-community/regexpp, @eslint/js, @floating-ui/core, @floating-ui/dom, @floating-ui/utils, @hexagon/base64, @img/colour, @inlang/paraglide-js, @inlang/plugin-message-format, @inlang/recommend-sherlock, @inlang/sdk, @jridgewell/gen-mapping, @jridgewell/remapping, @jridgewell/resolve-uri, @jridgewell/sourcemap-codec, @jridgewell/trace-mapping, @keyv/bigmap, @keyv/serialize, @layerstack/svelte-actions, @layerstack/svelte-state, @layerstack/utils, @levischuck/tiny-cbor, @lezer/common, @lezer/highlight, @lezer/lr, @lezer/yaml, @lix-js/sdk, @marijn/find-cluster-break, @napi-rs/wasm-runtime, @noble/hashes, @oxc-minify/binding-android-arm-eabi, @oxc-minify/binding-android-arm64, @oxc-minify/binding-darwin-arm64, @oxc-minify/binding-darwin-x64, @oxc-minify/binding-freebsd-x64, @oxc-minify/binding-linux-arm-gnueabihf, @oxc-minify/binding-linux-arm-musleabihf, @oxc-minify/binding-linux-arm64-gnu, @oxc-minify/binding-linux-arm64-musl, @oxc-minify/binding-linux-ppc64-gnu, @oxc-minify/binding-linux-riscv64-gnu, @oxc-minify/binding-linux-riscv64-musl, @oxc-minify/binding-linux-s390x-gnu, @oxc-minify/binding-linux-x64-gnu, @oxc-minify/binding-linux-x64-musl, @oxc-minify/binding-openharmony-arm64, @oxc-minify/binding-wasm32-wasi, @oxc-minify/binding-win32-arm64-msvc, @oxc-minify/binding-win32-ia32-msvc, @oxc-minify/binding-win32-x64-msvc, @oxc-project/types, @peculiar/asn1-android, @peculiar/asn1-asym-key, @peculiar/asn1-cms, @peculiar/asn1-csr, @peculiar/asn1-ecc, @peculiar/asn1-pfx, @peculiar/asn1-pkcs8, @peculiar/asn1-pkcs9, @peculiar/asn1-rsa, @peculiar/asn1-schema, @peculiar/asn1-x509, @peculiar/asn1-x509-attr, @peculiar/asn1-x509-post-quantum, @peculiar/utils, @peculiar/x509, @phc/format, @pinojs/redact, @pm2/pm2-version-check, @polka/url, @rolldown/binding-android-arm-eabi, @rolldown/binding-android-arm64, @rolldown/binding-darwin-arm64, @rolldown/binding-darwin-x64, @rolldown/binding-freebsd-x64, @rolldown/binding-linux-arm-gnueabihf, @rolldown/binding-linux-arm64-gnu, @rolldown/binding-linux-arm64-musl, @rolldown/binding-linux-ppc64-gnu, @rolldown/binding-linux-s390x-gnu, @rolldown/binding-linux-x64-gnu, @rolldown/binding-linux-x64-musl, @rolldown/binding-openharmony-arm64, @rolldown/binding-wasm32-wasi, @rolldown/binding-win32-arm64-msvc, @rolldown/binding-win32-x64-msvc, @rolldown/pluginutils, @simplewebauthn/browser, @simplewebauthn/server, @sinclair/typebox, @standard-schema/spec, @sveltejs/acorn-typescript, @sveltejs/adapter-node, @sveltejs/adapter-server, @sveltejs/kit, @sveltejs/load-config, @sveltejs/vite-plugin-svelte, @tailwindcss/node, @tailwindcss/oxide, @tailwindcss/oxide-android-arm64, @tailwindcss/oxide-darwin-arm64, @tailwindcss/oxide-darwin-x64, @tailwindcss/oxide-freebsd-x64, @tailwindcss/oxide-linux-arm-gnueabihf, @tailwindcss/oxide-linux-arm64-gnu, @tailwindcss/oxide-linux-arm64-musl, @tailwindcss/oxide-linux-x64-gnu, @tailwindcss/oxide-linux-x64-musl, @tailwindcss/oxide-wasm32-wasi, @tailwindcss/oxide-win32-arm64-msvc, @tailwindcss/oxide-win32-x64-msvc, @tailwindcss/vite, @tybys/wasm-util, @types/better-sqlite3, @types/chai, @types/deep-eql, @types/estree, @types/json-schema, @types/node, @types/nodemailer, @types/qrcode, @types/web-push, @types/ws, @typescript-eslint/eslint-plugin, @typescript-eslint/parser, @typescript-eslint/project-service, @typescript-eslint/scope-manager, @typescript-eslint/tsconfig-utils, @typescript-eslint/type-utils, @typescript-eslint/types, @typescript-eslint/typescript-estree, @typescript-eslint/utils, @typescript-eslint/visitor-keys, @vitest/mocker, @vitest/spy, @xterm/addon-fit, @xterm/addon-web-links, @xterm/xterm, acme-client, acorn, acorn-jsx, agent-base, ajv, amp, amp-message, ansi-regex, ansi-styles, argon2, array-timsort, asn1.js, assertion-error, async, asynckit, atomic-sleep, axios, balanced-match, better-sqlite3, binary-extensions, bits-ui, bn.js, brace-expansion, buffer-from, cacheable, call-bind-apply-helpers, camelcase, chai, chokidar, clsx, cn, color-convert, color-name, combined-stream, commander, comment-json, consola, cookie, crelt, croner, cross-env, cross-spawn, dayjs, debug, decamelize, deep-is, delayed-stream, dequal, devalue, dijkstrajs, drizzle-kit, dunder-proto, emoji-regex, enhanced-resolve, es-define-property, es-errors, es-module-lexer, es-object-atoms, es-set-tostringtag, esbuild, escape-string-regexp, eslint, eslint-config-prettier, eslint-plugin-svelte, esm-env, esrap, estree-walker, eventemitter2, extrareqp2, fast-deep-equal, fast-json-patch, fast-json-stable-stringify, fast-levenshtein, fdir, fflate, file-entry-cache, find-up, flat-cache, follow-redirects, form-data, fsevents, function-bind, get-intrinsic, get-proto, get-tsconfig, globals, gopd, has-symbols, has-tostringtag, hashery, hasown, hookified, http_ece, https-proxy-agent, ignore, imurmurhash, inline-style-parser, is-binary-path, is-extglob, is-fullwidth-code-point, is-glob, is-reference, jiti, js-yaml, json-schema-traverse, json-stable-stringify-without-jsonify, json5, jwa, jws, keyv, known-css-properties, kysely, layerchart, levn, lilconfig, locate-character, locate-path, lodash, lz-string, magic-string, math-intrinsics, memoize, mime-db, mime-types, mimic-function, mode-watcher, mri, mrmime, ms, nanoid, napi-windows-process-start-time, natural-compare, node-addon-api, node-fetch-native, node-gyp-build, node-pty, normalize-path, obug, on-exit-leak-free, optionator, otpauth, oxc-minify, p-limit, p-locate, p-try, path-exists, path-key, picomatch, pidusage, pino, pino-abstract-transport, pino-std-serializers, pm2-deploy, pngjs, postcss, postcss-load-config, postcss-safe-parser, postcss-scss, postcss-selector-parser, prelude-ls, prettier, prettier-plugin-svelte, prettier-plugin-tailwindcss, process-warning, proxy-agent-negotiate, punycode, pvtsutils, pvutils, qified, qrcode, quick-format-unescaped, readdirp, real-require, require-directory, resolve-pkg-maps, rolldown, run-series, runed, sade, safe-buffer, safe-stable-stringify, safer-buffer, shadcn-svelte, shebang-command, shebang-regex, sirv, sonic-boom, source-map-support, std-env, string-width, strip-ansi, style-mod, style-to-object, svelte, svelte-check, svelte-eslint-parser, svelte-sonner, svelte-toolbelt, tabbable, tailwind-variants, tailwindcss, tapable, thread-stream, tinybench, tinyexec, tinyglobby, totalist, ts-api-utils, tsx, tsyringe, tw-animate-css, tx2, type-check, typescript-eslint, undici, undici-types, unplugin, urlpattern-polyfill, util-deprecate, uuid, valibot, vite, vitefu, vitest, w3c-keyname, webpack-virtual-modules, why-is-node-running, word-wrap, wrap-ansi, ws, yargs, yocto-queue, zimmerframe, zod

### ISC

@lucide/svelte, ansis, anymatch, cliui, d3-array, d3-chord, d3-color, d3-contour, d3-delaunay, d3-dispatch, d3-force, d3-format, d3-geo, d3-geo-voronoi, d3-hierarchy, d3-interpolate, d3-path, d3-polygon, d3-quadtree, d3-random, d3-scale, d3-scale-chromatic, d3-shape, d3-time, d3-time-format, d3-timer, d3-tricontour, delaunator, flatted, get-caller-file, glob-parent, inherits, internmap, isexe, json-stringify-safe, minimalistic-assert, picocolors, require-main-filename, semver, set-blocking, split2, which, which-module, y18n, yaml, yargs-parser

### Apache-2.0

@drizzle-team/brocli, @eslint/config-array, @eslint/config-helpers, @eslint/core, @eslint/object-schema, @eslint/plugin-kit, @humanfs/core, @humanfs/node, @humanfs/types, @humanwhocodes/module-importer, @humanwhocodes/retry, @img/sharp-darwin-arm64, @img/sharp-darwin-x64, @img/sharp-freebsd-wasm32, @img/sharp-linux-arm, @img/sharp-linux-arm64, @img/sharp-linux-ppc64, @img/sharp-linux-riscv64, @img/sharp-linux-s390x, @img/sharp-linux-x64, @img/sharp-linuxmusl-arm64, @img/sharp-linuxmusl-x64, @img/sharp-webcontainers-wasm32, @internationalized/date, @playwright/test, @swc/helpers, aria-query, axobject-query, binaryen, detect-libc, drizzle-orm, ecdsa-sig-formatter, eslint-visitor-keys, expect-type, playwright, playwright-core, reflect-metadata, sharp, typescript

### MPL-2.0

@axe-core/playwright, axe-core, lightningcss, lightningcss-android-arm64, lightningcss-darwin-arm64, lightningcss-darwin-x64, lightningcss-freebsd-x64, lightningcss-linux-arm-gnueabihf, lightningcss-linux-arm64-gnu, lightningcss-linux-arm64-musl, lightningcss-linux-x64-gnu, lightningcss-linux-x64-musl, lightningcss-win32-arm64-msvc, lightningcss-win32-x64-msvc, web-push

### Apache-2.0 WITH LLVM-exception

@bytecodealliance/jco-node-fs, @bytecodealliance/jco-node-fs-darwin-arm64, @bytecodealliance/jco-node-fs-darwin-x64, @bytecodealliance/jco-node-fs-linux-arm64-gnu, @bytecodealliance/jco-node-fs-linux-arm64-musl, @bytecodealliance/jco-node-fs-linux-x64-gnu, @bytecodealliance/jco-node-fs-linux-x64-musl, @bytecodealliance/jco-node-fs-win32-arm64-msvc, @bytecodealliance/jco-node-fs-win32-x64-msvc, @bytecodealliance/jco-transpile, @bytecodealliance/preview2-shim, @bytecodealliance/preview3-shim

### LGPL-3.0-or-later

@img/sharp-libvips-darwin-arm64, @img/sharp-libvips-darwin-x64, @img/sharp-libvips-linux-arm, @img/sharp-libvips-linux-arm64, @img/sharp-libvips-linux-ppc64, @img/sharp-libvips-linux-riscv64, @img/sharp-libvips-linux-s390x, @img/sharp-libvips-linux-x64, @img/sharp-libvips-linuxmusl-arm64, @img/sharp-libvips-linuxmusl-x64

### BSD-2-Clause

dotenv, eslint-scope, espree, esprima, esrecurse, estraverse, esutils, uri-js

### BSD-3-Clause

asn1js, buffer-equal-constant-time, d3-interpolate-path, d3-tile, esquery, source-map, source-map-js

### Apache-2.0 AND LGPL-3.0-or-later

@img/sharp-win32-arm64, @img/sharp-win32-ia32, @img/sharp-win32-x64

### BlueOak-1.0.0

@isaacs/nonrecursive-glob-match, graceful-fs, minimatch

### 0BSD

tslib

### AGPL-3.0

pm2

### Apache-2

@pm2/js-api

### Apache-2.0 AND LGPL-3.0-or-later AND MIT

@img/sharp-wasm32

### BSD-3-Clause OR GPL-2.0

node-forge

### MIT-0

nodemailer

### OFL-1.1

@fontsource-variable/inter

### Public Domain OR MIT

tv4

### Python-2.0

argparse

### Unlicense

robust-predicates
