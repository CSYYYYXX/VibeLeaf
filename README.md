<p align="center">
  <img src="docs/media/wordmark.svg" width="100%" alt="VibeLeaf">
</p>

<p align="center"><strong>Highlight a sentence in a PDF. Discuss it with your coding agent. Review the LaTeX diff.</strong></p>

<p align="center">
  English · <a href="README.zh-CN.md">简体中文</a>
  &nbsp; / &nbsp; <a href="#quick-start">Quick start</a>
  &nbsp; / &nbsp; <a href="#clients">Clients</a>
  &nbsp; / &nbsp; <a href="#self-hosting">Self-hosting</a>
  &nbsp; / &nbsp; <a href="LICENSE">AGPL-3.0</a>
</p>

VibeLeaf connects **self-hosted Overleaf Community Edition** to coding agents through the Model Context Protocol (MCP). Select text in a compiled paper and the agent gets the quote, page, and source locations. In Codex Desktop, the selection goes straight to the conversation that opened the reader.

![A researcher selects a claim in the PDF, asks for a narrower wording, approves the suggestion and checks the recompiled page and source diff.](docs/media/en/reader.gif)

<p align="center"><a href="docs/media/en/reader.png">View the final diff</a> · 14-second walkthrough using the real reader, a sample paper and simulated agent and build responses.</p>

## One sentence, from PDF to source

The abstract says “Longer contexts **always** improve retrieval accuracy.” Your study tested five lengths. Does the evidence support *always*?

1. **Select the claim.** Choose **Discuss** and ask the question. The conversation gets the quotation and a SyncTeX hint, here `main.tex` at line 18.
2. **Consider the reply.** The agent suggests “In our evaluation, longer contexts improved retrieval accuracy.” You can keep discussing it or click **Apply suggestion**.
3. **Check the result.** The agent reads the current source, replaces a unique match and recompiles. Open **History** to compare the diff with the PDF. A stale revision blocks the edit. Undo checks the file before restoring it, so a later coauthor edit is preserved.

Prefer to skip the discussion? **Edit** authorizes an edit when you send the selection.

## Quick start

You need a site running the [VibeLeaf Web image](#self-hosting), an account with edit access, Node.js 22.13+ and Chrome, Chromium, Edge or Brave for sign-in. The connector alone cannot add these features to overleaf.com.

**Language.** VibeLeaf opens in Simplified Chinese for Chinese browsers and English otherwise. Use **中文** or **EN** to switch. The site and the local reader remember your choice separately. The embedded MCP panel follows its browser. Your manuscript and comments stay in their original language.

1. Open **Agent connections** from the account menu, or visit `/user/agent-connections` on your site. Choose a client and download the connector.
2. Extract the archive and run the commands shown on the page. Sign in to the same account in the browser window. Keep the extracted directory in place.
3. Reload MCP or start a new chat and ask the agent to call `paper_projects`. Check the project name and URL before opening it.

<details>
<summary>Example terminal setup for Codex</summary>

In the extracted connector directory, with the Codex CLI on your PATH, replace the example origin with your site.

```sh
npm install --omit=dev --ignore-scripts
OVERLEAF_BASE_URL='https://papers.example.org' node connect.mjs codex
```

Use `--print-config` to generate a local config for manual import. If the sign-in browser is installed in a custom location, set `OVERLEAF_BROWSER_PATH` to its executable. Keep session files and generated configs private.

</details>

**In Codex Desktop**, try this in the chat where you want to discuss the paper.

> Use `paper_open` to open my paper library in the built-in browser. When I select a passage, discuss it with me before editing.

**In the Overleaf editor**, compile the PDF, select a passage, pick a connection and choose **Add task**. Ask that client to call `paper_workbench` or `pending_pdf_tasks`. Editor tasks go to the selected connection. A selection in the Codex reader stays with its original chat.

## Clients

| Client | Connector argument | Where selections arrive |
| --- | --- | --- |
| Codex Desktop | `codex` | Current chat, editor inbox and paired phone |
| Claude Code | `claude-code` | Editor inbox |
| Antigravity | `antigravity` | Editor inbox |
| OpenCode 2 | `opencode` | Editor inbox |
| Other stdio MCP clients | `other` | Editor inbox via manual configuration |

Each account can register multiple devices and choose a default connection. Clients with MCP Apps can render an interactive workbench. Text clients can read the same tasks by ID.

The Codex reader uses a local App Server with `thread/read` and experimental `thread/queue/*` support. A queued request runs when the original conversation is loaded and idle, subject to its existing tool approvals. The full discussion, edit, compile and undo flow has been tested with Codex. Other clients have configuration support and still need end-to-end testing.

## Continue on your phone

<p align="center">
  <img src="docs/media/en/mobile-compose.png" width="36%" alt="A highlighted sentence and a question ready to send from a phone">
  &nbsp;&nbsp;
  <img src="docs/media/en/mobile.png" width="36%" alt="The same sentence with an agent reply and a button to approve the edit">
</p>

Enable **Mobile** in the desktop reader. Sign in at `/mobile` on the same HTTPS site. Keep your computer awake, connected, and running both Codex and the reader.

| Mode | What happens when you send a note |
| --- | --- |
| Collect only | The note waits in the reader until you send it to the conversation from your computer. |
| Auto in this chat | Pair with the eight-digit code. The desktop queues your request with the chat’s existing context, permissions and model usage. |

Each session lasts up to eight hours and allows up to 20 automatic actions. Whole-paper requests are discussion only. Mobile edits require a unique plain-text match in a `.tex` file. In automatic mode you can also type the replacement yourself and recompile without a model call. The desktop reader stays on loopback.

## Work with coauthors

![Submission calendar, assignment owners, deadline countdowns and local times for a sample project](docs/media/en/workspace.png)

- **Deadlines.** Track submission stages in the venue’s time zone, including Anywhere on Earth (AoE). Export upcoming dates as an iCalendar file.
- **Assignments.** Give a section to a coauthor, record the acceptance criteria and track completion.
- **Evidence.** Link a claim or figure to its reference, experiment version and review notes. Agents can read these records with `paper_workspace`.

In-app reminders are the default. Email and Feishu require server configuration and project-owner opt-in. To add a plugin, start with an [existing module](image/research/plugins), declare the fields and rebuild the image. Plugins run as trusted server code. See the [plugin and delivery guide (中文)](image/research/README.md).

## Self-hosting

VibeLeaf builds a replacement Web image for an existing **Overleaf CE 6.3.4** deployment. Use Docker, Node.js 24 and pnpm 11.25.0. Back up your project data, database and configuration, and test on an isolated instance first.

```sh
git clone https://github.com/CSYYYYXX/VibeLeaf.git
cd VibeLeaf
pnpm install --frozen-lockfile
pnpm release
docker build -f image/Dockerfile -t vibeleaf:0.6.0 .
```

`pnpm release` runs the tests, builds the browser assets and writes the source archive, connector and `SHA256SUMS` to `dist/`. The Web image serves both archives to signed-in users.

<details>
<summary>Optional TeX Live packages and Chinese typesetting</summary>

Replace the final Docker build above with these commands.

```sh
docker build -f image/texlive.Dockerfile -t overleaf-tex:6.3.4 .
docker build --build-arg RUNTIME_IMAGE=overleaf-tex:6.3.4 -f image/Dockerfile -t vibeleaf:0.6.0 .
```

</details>

With Overleaf Toolkit, merge this into `config/docker-compose.override.yml`. Keep the existing MongoDB, Redis and project volumes.

```yaml
services:
  sharelatex:
    image: vibeleaf:0.6.0
    environment:
      OVERLEAF_APP_NAME: VibeLeaf
```

Run `bin/docker-compose up -d --no-deps sharelatex` from the Toolkit directory. Check login, compilation and one test selection before inviting authors. After upgrading, update local connectors, reload MCP and reopen the reader.

## Inside VibeLeaf

| Component | Entry points |
| --- | --- |
| Client registration and MCP tools | [connect.mjs](connect.mjs) · [mcp.mjs](mcp.mjs) |
| Local PDF reader and chat delivery | [reader](reader/) · [companion.mjs](companion.mjs) · [codex-queue.mjs](codex-queue.mjs) |
| Revision checks, writes and undo | [tasks.mjs](tasks.mjs) · [server handlers](image/agent-tasks.mjs) |
| Editor selections and MCP Apps | [PDF selection](image/pdf-agent-task.tsx) · [workbench](workbench/) |
| Phone pairing and delivery | [mobile](image/mobile/) · [relay](mobile-relay.mjs) |

**Privacy.** Selections, replies and revision history live on your site. Content sent to an agent can enter its model context. Check your team’s policy for unpublished work, use HTTPS and keep the reader’s local port private.

**Guides in Chinese** · [Usage](docs/usage.md) · [Upgrading](docs/release.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

VibeLeaf is an independent extension for [Overleaf Community Edition](https://github.com/overleaf/overleaf) under [AGPL-3.0-only](LICENSE). See [NOTICE](NOTICE.md) for acknowledgements and third-party licenses.
