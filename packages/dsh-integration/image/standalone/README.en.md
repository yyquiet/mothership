# Deploy a standalone DSH app on Linux

[简体中文](README.md)

Choose Docker Compose or Node.js. Run the deployment commands from the extracted application directory.

## Before you start

- Use a dedicated, unprivileged account on Linux x86_64 or ARM64. Allow at least 2 GiB of free space plus room for unpacked plugins.
- Run `sha256sum *.tar.gz` in the download directory and compare the result with the SHA-256 on the download page. Review the plugin code and redistribution licenses. Check that binaries and interpreters work on the target machine.
- The first installation requires access to npm. Docker also needs access to the official Node.js image.

## Option 1 — Docker Compose

Start the app. Installing plugins for the first time can take a few minutes.

```sh
docker compose up -d --build
docker compose logs -f app
```

When the logs show `Native Web and Bundle inventory ready`, press Ctrl+C to stop following the logs. Retrieve the private launch URL.

```sh
docker compose exec app cat data/launch.url
```

Compose stores data in a named volume mounted at `/app/data`. The default project name comes from the extracted directory name. Its short hash distinguishes packages with different contents.

To run multiple apps, copy `.env.example` to `.env` in each directory and set a different `DSH_PORT` for each app. If you rename directories or run multiple copies of one package, also set a unique `COMPOSE_PROJECT_NAME` in each file to keep volumes separate.

## Option 2 — Node.js 24.24.0 and npm

To change the port, set the `DSH_PORT` environment variable before starting the app. Keep the entire directory together, including the dependencies in `runtime/` and the plugins in `plugins/`.

```sh
./install.sh
./start.sh
```

Leave the app running. Once startup completes, open a second terminal in the same directory and retrieve the private launch URL.

```sh
cat data/launch.url
```

## Access and configuration

The private launch URL contains a DSH login token. Your browser exchanges it for a session cookie. Keep the URL private. Never share, upload or log it.

The host listens on loopback by default. For remote access, use SSH port forwarding. Replace `user@host` with your server account and address, and adjust the ports if needed.

```sh
ssh -L 3080:127.0.0.1:3080 user@host
```

For a trusted reverse proxy, set `DSH_PUBLIC_URL` to a dedicated HTTPS origin without a path. Forward only requests for that origin. Preserve Host, Origin, WebSocket upgrade headers and cookie scope. Avoid wildcard listeners and shared domains.

Plugins start with their defaults. Personal settings and permissions from the source workbench stay there. Configure the model, API key and service credentials in DSH settings. Test agents, skills, MCP servers and plugin services individually. External services may still require configuration after the web interface opens.

## Backups and troubleshooting

- Stop the app before backing up `data/home`, `data/agents` and `data/workspace`. For Docker, back up the corresponding directories in the named volume.
- Restarting the same package reuses the existing data. Use a fresh directory and a separate volume for each new version.
- If installation fails, check the network, disk space, permissions and dependencies. Correct the problem and retry with the same package.
- If an integrity check fails, obtain a clean copy from a trusted source and preserve the existing data.
