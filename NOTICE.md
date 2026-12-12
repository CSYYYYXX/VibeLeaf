# VibeLeaf

VibeLeaf is an independent extension for self-hosted Overleaf Community Edition. It is not an official Overleaf product and is not endorsed by Overleaf. This repository contains VibeLeaf's source code and build instructions. The Docker build applies the modifications to [Overleaf Community Edition](https://github.com/overleaf/overleaf) 6.3.4.

VibeLeaf is available under the [GNU Affero General Public License version 3](LICENSE) (AGPL-3.0-only), without warranty. See [the upstream license](https://github.com/overleaf/overleaf/blob/main/LICENSE) for Overleaf. Original notices remain applicable. The image pins the upstream frontend by digest in `image/Dockerfile`.

Site users can download the source of the installed modifications from **VibeLeaf 源码** in the account menu, or from `/user/agent-connections/source` after signing in. The source archive includes the Dockerfile, pinned dependencies, build scripts, and instructions. Operators who change VibeLeaf should rebuild that archive alongside the deployed version.

## Third-party components

- The connector uses [overleaf-web-mcp](https://www.npmjs.com/package/overleaf-web-mcp), the [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk), [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) and [Zod](https://github.com/colinhacks/zod). The bundled workbench's notices are included in `workbench/NOTICES.txt` in the connector.
- [PDF.js](https://github.com/mozilla/pdf.js) is distributed by Mozilla under Apache-2.0. The server image includes the distribution's license and accompanying notices for fonts, CMaps and WebAssembly files. The connector installs the package from its lockfile.
- The original source packages and their respective license terms remain available through the pinned dependencies. Product and service names identify compatible software.
