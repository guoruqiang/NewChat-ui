# NewChat-ui

[简体中文](README.md) · **English**

A web chat client for [New API](https://github.com/QuantumNous/new-api). Chats stay on the device. The browser contacts New API directly. Docker enables a same-origin image relay by default so you can retrieve images after a refresh or a network interruption. Static hosting also works.

![Desktop](docs/design/desktop.png)

## Features

- **Chat**: switch models and reasoning effort, search the web, generate images, and attach images, PDF, Word, or code files.
- **Work**: at Medium effort or above, run multi-step tasks and produce reports, tables, and slides. Export DOCX, XLSX, and PPTX.
- **Code**: write new code, or attach files and review changes one by one. Run Python and JavaScript in the browser.
- **Organize**: projects, library, pages, full-text search, pinning, memory, and temporary chats.
- **Sign in**: OAuth, a New API chat preset, or an API key.
- Works on mobile, in dark mode, in Simplified Chinese and English. Interrupted replies keep the text already received.

## Deploy

Requires Docker and Compose.

1. Put [docker-compose.yml](docker-compose.yml) and [.env.example](.env.example) in one directory and rename the latter to `.env`.
2. Set your New API root in `.env`, without `/v1`:

   ```dotenv
   CHAT_API_BASE=https://api.example.com
   ```

3. Start it and open `http://localhost:3000`:

   ```sh
   docker compose pull
   docker compose up -d
   ```

Serve the site over HTTPS in production and allow its origin in New API. See the [deployment guide](docs/DEPLOY.md) (Chinese) for OAuth, version pinning, static hosting, and rollback.

The site name defaults to NewChat-ui. Set `CHAT_SITE_NAME` to change it, then run `docker compose up -d` again.

> `CHAT_*` settings are visible to the browser. Never put an API key in `.env`.

The interface starts in Simplified Chinese. Switch it in **设置 → 通用 → 语言 → English**.

## Development

Requires Node.js 22.13 or later.

```sh
npm ci
cp config.example.yml config.yml   # set apiBase
npm run dev
```

Use `npm run typecheck` to check types, `npm run build` to build into `dist/`, and `npm run preview` to preview the build.

`main` contains only the files needed for a release. Tests and development docs live on `alpha`; please send changes there.

## Data and privacy

- API keys and conversations are stored in the user's browser. Export a backup in **Settings → Data** before changing devices.
- For image generation and edits, the relay forwards the API key, prompt and reference images to the configured New API instance. It keeps the result in memory until the browser confirms receipt or for one hour after generation, whichever comes first. It writes no request data to disk or logs. Set `CHAT_IMAGE_RELAY=false` to disable it.
- Prompts and attachments are sent to your New API instance and its providers. Their retention policies apply.
- Medium effort or above, subagents, and deep research make multiple model calls and use more credits.

## Acknowledgements

Built on [assistant-ui](https://github.com/assistant-ui/assistant-ui) and [shadcn/ui](https://github.com/shadcn-ui/ui), designed for [New API](https://github.com/QuantumNous/new-api), with in-browser Python by [Pyodide](https://github.com/pyodide/pyodide). Thanks to their authors and to everyone behind our dependencies.

## License

[MIT](LICENSE)
