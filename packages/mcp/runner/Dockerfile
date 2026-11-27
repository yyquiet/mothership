FROM ghcr.io/astral-sh/uv:0.10.12 AS uv
FROM node:24-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git python3 \
 && rm -rf /var/lib/apt/lists/* \
 && npm install --prefix /opt/mothership --omit=dev @modelcontextprotocol/sdk@1.32.2
COPY --from=uv /uv /uvx /usr/local/bin/
COPY mcp-runner.mjs /opt/mothership/mcp-runner.mjs
WORKDIR /home/node
USER node
EXPOSE 3081
ENTRYPOINT ["node", "/opt/mothership/mcp-runner.mjs"]
