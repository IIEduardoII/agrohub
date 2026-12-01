# Verified upstream license overrides

Each override is scoped to one exact package name and version. Never reuse it for a later release without checking that release's own source.

## Additional verified packages

- `input-otp@1.4.2`: official npm metadata identifies `guilhermerodz/input-otp`, `gitHead=81ccdb48c010d800b24942aa231909f0c971b1ca`; its commit-pinned [LICENSE](https://github.com/guilhermerodz/input-otp/blob/81ccdb48c010d800b24942aa231909f0c971b1ca/LICENSE) is MIT, copyright 2024 Guilherme Rodz. File SHA-256: `079031192fea535a245aa64a637d8433c406b82a14f91c3606b1d63e41c00152`.
- `react-resizable-panels@3.0.6`: official npm metadata identifies `bvaughn/react-resizable-panels`, `gitHead=43a071df6bb96d54e8b81a6be0e2d453af45cc4b`; its commit-pinned [LICENSE](https://github.com/bvaughn/react-resizable-panels/blob/43a071df6bb96d54e8b81a6be0e2d453af45cc4b/LICENSE) is MIT, copyright 2023 Brian Vaughn. File SHA-256: `8b21167f99f3c016b39473b2984ceb03b54bf796dd9a7c74fcb80cfd513fe8a8`.
- `rehype-katex@7.0.1` maps through npm metadata to `remarkjs/remark-math`, `gitHead=88a9497e1ede93b958237c85edbf5651faeca7af`; `remark-math@6.0.0` maps to `d5d0660b150810a535bbb07eac6cc96a4510aa24`. The lowercase root `license` at each exact commit is MIT, copyright 2017 Junyoung Choi. Each exact package/version has its own override and commit URL; both texts have SHA-256 `cb992262f361a5359e6771c28740d33c7041e15332ae8537fae40538992591a9`.
- npm metadata for `agent-base@6.0.2`, `cookie-signature@1.0.6` and `https-proxy-agent@5.0.1` links exact versions to upstream commits whose trees contain no LICENSE/NOTICE/COPYING file. Their complete MIT sections from the exact published README files are documented below; no generic license text or package author was substituted.

## Radix primitives packages

- The installed packages are `@radix-ui/number@1.1.1`, `@radix-ui/react-compose-refs@1.1.2`, `@radix-ui/react-context@1.1.2`, and `@radix-ui/react-direction`, `@radix-ui/react-id`, `@radix-ui/react-use-callback-ref`, `@radix-ui/react-use-layout-effect`, `@radix-ui/react-use-previous`, `@radix-ui/react-use-size`, and `@radix-ui/react-use-escape-keydown`, all `1.1.1`.
- The official npm registry metadata for each exact version reports the repository `radix-ui/primitives` and the same `gitHead`: `fcef0668a5c827e5a4baac405474d75680f9a4eb`. The corresponding [LICENSE at that immutable commit](https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE) is MIT and identifies `Copyright (c) 2022 WorkOS`.
- `radix-primitives-fcef0668a5c827e5a4baac405474d75680f9a4eb-LICENSE.txt` was fetched from that commit. SHA-256: `0e80a2d229d2fd4fc7e8636142ec5d0ff0bc031f14c15b682e2ac01dfd5b5138`.
- The generator maps the ten package/version pairs listed above. The link is commit-pinned; the package-to-commit association comes from official npm version metadata, rather than a similarly named Git tag.
- `@radix-ui/react-use-escape-keydown@1.1.1` is also included in the Web bundle. Its [exact npm version metadata](https://registry.npmjs.org/%40radix-ui%2freact-use-escape-keydown/1.1.1) reports `gitHead=fcef0668a5c827e5a4baac405474d75680f9a4eb`, MIT, and tarball integrity `sha512-Il0+boE7w/XebUHyBjroE+DbByORGR9KKmITzbR7MyQ4akpORYP/ZmbhAr0DG7RmmBqoOnZdy2QlvajJ2QA59g==`; the commit-pinned shared LICENSE above supplies its notice. The generator includes this exact package/version pair as the tenth Radix override.

## Embla Carousel 8.6.0

- Local package metadata identifies `embla-carousel`, `embla-carousel-react` and `embla-carousel-reactive-utils`, all at `8.6.0`, as MIT packages in the `davidjerleke/embla-carousel` repository.
- `embla-carousel-8.6.0-LICENSE.txt` was fetched from the official `v8.6.0` tag: <https://raw.githubusercontent.com/davidjerleke/embla-carousel/v8.6.0/LICENSE>.
- SHA-256: `992490064b90ec94c302fe5f29dcc14cb44145857064e46f9ffe6c8f511c1093`.
- The tagged text identifies David Jerleke and contains the MIT notice. It is used only for those three package/version pairs.

## Wouter 3.7.1

- Local package metadata identifies `wouter@3.7.1` as Unlicense in the `molefrog/wouter` repository.
- `wouter-3.7.1-UNLICENSE.txt` was fetched from the official `v3.7.1` tag: <https://raw.githubusercontent.com/molefrog/wouter/v3.7.1/LICENSE>.
- SHA-256: `6b0382b16279f26ff69014300541967a356a666eb0b91b422f6862f6b7dad17e`.
- The exact tag dedicates copyright interest to the public domain; the text is scoped only to `wouter@3.7.1`.

## drizzle-orm 0.45.4

- Local package metadata declares `Apache-2.0`, version `0.45.4`, author `Drizzle Team`, and the repository `drizzle-team/drizzle-orm`.
- `drizzle-orm-0.45.4-LICENSE.txt` was fetched from the official `0.45.4` tag: <https://github.com/drizzle-team/drizzle-orm/blob/0.45.4/LICENSE>.
- SHA-256: `c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4`.
- The tagged LICENSE contains the Apache 2.0 text and its generic copyright-notice template. It does not identify a copyright holder; the package author metadata is not treated as proof of copyright ownership. No package-specific NOTICE or copyright notice was verified.

## MIT notices from exact npm package README files

The three published package tarballs contain a complete MIT license section in their own README, despite lacking separate LICENSE/COPYING files. The lockfile pins the integrity of each exact registry tarball; extracted text is scoped to that package version and ends after the warranty/liability clause.

- `agent-base@6.0.2`: registry tarball [agent-base-6.0.2.tgz](https://registry.npmjs.org/agent-base/-/agent-base-6.0.2.tgz), lockfile integrity `sha512-RZNwNclF7+MS/8bDg70amg32dyeZGZxiDuQmZxKLAlQjr3jGyLx+4Kkk58UO7D2QdgFIQCovuSuZESne6RG6XQ==`; README `README.md`; SHA-256 of included license text `b3681ff73335c04770aa0367aa4ca72e77e5ca55007fc0bcb9d564d00cce20f4`. The text states `Copyright (c) 2013 Nathan Rajlich &lt;nathan@tootallnate.net&gt;`.
- `cookie-signature@1.0.6`: registry tarball [cookie-signature-1.0.6.tgz](https://registry.npmjs.org/cookie-signature/-/cookie-signature-1.0.6.tgz), lockfile integrity `sha512-QADzlaHc8icV8I7vbaJXJwod9HWYp8uCqf1xa4OfNu1T7JVxQIrUgOWtHdNDtPiywmFbiS12VjotIXLrKM3orQ==`; README `Readme.md`; SHA-256 `9771dacd324f4cf3b07fa7f302b790517f0c82c2f91e15631c2124f070910471`. The text states `Copyright (c) 2012 LearnBoost &lt;tj@learnboost.com&gt;`.
- `https-proxy-agent@5.0.1`: registry tarball [https-proxy-agent-5.0.1.tgz](https://registry.npmjs.org/https-proxy-agent/-/https-proxy-agent-5.0.1.tgz), lockfile integrity `sha512-dFcAjpTQFgoLMzC2VwU+C/CbS7uRL0lWmxDITmqm7C+7F0Odmj6s9l6alZc6AELXhrnggM2CeWSXHGOdX2YtwA==`; README `README.md`; SHA-256 `b3681ff73335c04770aa0367aa4ca72e77e5ca55007fc0bcb9d564d00cce20f4`. The text states `Copyright (c) 2013 Nathan Rajlich &lt;nathan@tootallnate.net&gt;`.

The README excerpt is evidence for the license text and notice in those package archives, not a legal opinion. The generator exceptions apply only when the exact package/version lacks a license file and do not infer the AgroHub copyright holder.
