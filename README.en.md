# NewChat-ui

[简体中文](README.md) · **English**

A web chat client for [New API](https://github.com/QuantumNous/new-api). Chats stay on the device. The Docker image includes a small Rust backend: switch chats, lock your phone or close the page after asking, and the reply is in place when you return. Unfinished tasks continue on their own. Static hosting also works.

![Desktop](docs/design/desktop.png)

## Features

- **Chat**: switch models and reasoning effort, search the web, generate images, and attach images, PDF, Word, or code files.
- **Create image** works across turns. Open the plus menu, choose **Create image**, then select the label to set format, aspect ratio, resolution, quality and image count. Combine reference images or edit an earlier result. Use the image menu to regenerate, resize or convert a copy. Open a picture to edit a region.
- **Work**: at Medium effort or above, run multi-step tasks and produce reports, tables, and slides. Export DOCX, XLSX, and PPTX.
- **Code**: write new code, or attach files and review changes one by one. Run Python and JavaScript in the browser.
- **Organize**: projects, library, pages, full-text search, pinning, memory, and temporary chats.
- **Sign in**: OAuth, a New API chat preset, or an API key.
- **Long chats**: near the model's limit, earlier messages are compacted automatically with OpenAI's own compaction. You can also type `/compact`. The original messages stay in place. This needs an OpenAI model on the Responses API.
- **Sync across devices**: connect your own Jianguoyun, Nextcloud, OpenList, or other WebDAV drive. Everything is encrypted in the browser before upload, and this site stores none of it. Off by default.
- **Close the page safely**: the backend finishes receiving the current turn. Come back within an hour and it is filled in, without sending the request again.
- Works on mobile, in dark mode, in Simplified Chinese and English. Interrupted replies keep the text already received.

You can also ask for images in regular chat. Supported channels can return PNG, JPEG, WebP, SVG or GIF. The browser sanitizes SVGs before saving them and uses the first frame of a GIF for edits. Availability, permissions and prices depend on the provider.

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

Serve the site over HTTPS in production. See the [deployment guide](docs/DEPLOY.md) (Chinese) for the reverse proxy, OAuth, version pinning, and static hosting.

To upgrade from an earlier version, run step 3 again. Your existing `docker-compose.yml` and `.env` keep working. Add the data volume from the new Compose file so that replies still waiting to be collected survive when the container is recreated.

The site name defaults to NewChat-ui. Set `CHAT_SITE_NAME` to change it, then run `docker compose up -d` again.

If `CHAT_API_BASE` is blank or a same-origin path, set `API_UPSTREAM` to the New API root URL reachable from the container. Without it, the browser contacts New API directly and replies cannot be collected after the page closes. Users can turn off image previews under **Settings → General**. Set `CHAT_IMAGE_PREVIEW=false` to disable them site-wide.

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

- API keys and conversations are stored in the user's browser, never in the cloud. Before changing devices, export a backup in **Settings → Data**, or sync through your own cloud drive. See the [setup steps](docs/DEPLOY.md#网盘同步) (Chinese).
- With Docker, prompts, context and the API key pass through this site's backend to your New API instance. The backend does not store or log the key or the prompt. Replies are encrypted, deleted as soon as the browser has saved them, and kept for one hour at most. Temporary chats are forwarded without being stored.
- Prompts and attachments are sent to your New API instance and its providers. Their retention policies apply.
- Higher effort levels, subagents, deep research and Create image can make multiple calls. Create image allows up to 8 results and 12 image requests per question, with up to 3 requests at once. Vision models also receive thumbnails, which may incur input charges.
- While the page is closed, the backend finishes only the current turn, not the remaining steps of a task. After a relaunch, the app returns to the chat with a pending reply. Open locked or archived chats yourself. Replies cannot be collected in temporary chats, after one hour, with a different key, or once browser data is cleared.

## Acknowledgements

Built on [assistant-ui](https://github.com/assistant-ui/assistant-ui) and [shadcn/ui](https://github.com/shadcn-ui/ui), designed for [New API](https://github.com/QuantumNous/new-api), with in-browser Python by [Pyodide](https://github.com/pyodide/pyodide). Thanks to their authors and to everyone behind our dependencies.

## License

[MIT](LICENSE)
