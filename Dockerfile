FROM oven/bun:1.4.3 AS dependencies
WORKDIR /app
COPY package.json bun.lock ./
COPY app/package.json ./app/package.json
COPY packages ./packages
RUN bun install --frozen-lockfile

FROM dependencies AS cluster-init-build
COPY deploy/cluster-init.ts ./deploy/cluster-init.ts
RUN bun build deploy/cluster-init.ts --target=bun --outfile=/init.js

FROM oven/bun:1.4.3 AS cluster-init
COPY --from=cluster-init-build /init.js /init.js
USER bun
CMD ["bun", "/init.js"]

FROM dependencies AS rustfs-init-build
COPY deploy/rustfs-init.ts ./deploy/rustfs-init.ts
RUN bun build deploy/rustfs-init.ts --target=bun --outfile=/init.js

FROM oven/bun:1.4.3 AS rustfs-init
COPY --from=rustfs-init-build /init.js /init.js
USER bun
CMD ["bun", "/init.js"]

FROM dependencies AS web-build
COPY app/web ./app/web
RUN bun run --cwd app build:web

FROM node:24.23.0-bookworm-slim AS native
ARG DSH_VERSION
COPY packages/dsh-integration/versions /build/versions
COPY packages/dsh-integration/build.mjs /build/
COPY packages/dsh-integration/image/injection.json /build/image/
COPY packages/dsh-integration/image/build/install-native.mjs /build/image/build/
RUN node /build/image/build/install-native.mjs \
 && npm install --prefix /opt/mothership --omit=dev ws@8.21.0 tar-stream@3.3.0 \
 && mkdir -p /data/home /data/workspace && chown -R node:node /data \
 && modules="$(npm root -g)/@deepseek-ai/dsh/node_modules" \
 && ln -s "$modules/@deepseek-ai" /opt/mothership/node_modules/@deepseek-ai \
 && ln -s "$modules/@earendil-works" /opt/mothership/node_modules/@earendil-works
COPY packages/dsh-integration/runtime-update.mjs /opt/runtime-update.mjs
ENV DSH_HOME=/data/home DSH_AGENTS_HOME=/data/agents
WORKDIR /opt/mothership
USER root
EXPOSE 3080
ENTRYPOINT ["node", "--disable-sigusr1", "/opt/mothership/bootstrap.mjs"]

FROM native AS catalog
COPY packages/dsh-integration/image/injection.json packages/dsh-integration/image/managed-overlay.mjs packages/dsh-integration/image/plugin-query.mjs packages/dsh-integration/image/web-session.mjs /opt/mothership/
COPY packages/dsh-integration/image/relay.mjs /opt/mothership/probe-runtime.mjs
COPY packages/dsh-integration/__tests__/probe-relay.mjs /opt/mothership/relay.mjs
COPY packages/dsh-integration/__tests__/plugin-bundle-fixture.mjs packages/dsh-integration/__tests__/runtime-plugin-manager.mjs packages/dsh-integration/__tests__/plugin-image-catalog.mjs /probe/
USER node
RUN node --experimental-import-meta-resolve /probe/runtime-plugin-manager.mjs --build-catalog --generate-catalog > /tmp/catalog.json

FROM scratch AS catalog-output
COPY --from=catalog /tmp/catalog.json /plugin-image-catalog.json

FROM catalog AS cloud-release-build
USER root
WORKDIR /app
COPY --from=dependencies /app /app
RUN mkdir -p packages/dsh-integration/dist \
 && cp /tmp/catalog.json packages/dsh-integration/dist/plugin-image-catalog.json \
 && node --input-type=module -e "import {resolveTarget,serverTarget} from './packages/dsh-integration/build.mjs';console.log(JSON.stringify(serverTarget(resolveTarget())))" > /opt/dsh-target.json \
 && node packages/dsh-integration/image/build/cloud-release.mjs /release "$(npm root -g)/@deepseek-ai/dsh/node_modules" /standalone.json

FROM scratch AS cloud-release
COPY --from=cloud-release-build /release/ /

FROM dependencies AS server
ARG DSH_VERSION
COPY --from=cloud-release-build /opt/dsh-target.json /opt/dsh-target.json
COPY --from=catalog /tmp/catalog.json /app/packages/dsh-integration/dist/plugin-image-catalog.json
ENV DSH_VERSION=${DSH_VERSION} NODE_ENV=production HOST=0.0.0.0 PORT=3000 MOTHERSHIP_SKILL_ARTIFACT_DIR=/data/skills
COPY app/server ./app/server
COPY app/drizzle ./app/drizzle
COPY --from=cloud-release / /app/releases/cloud-dsh/current/
COPY --from=cloud-release-build /standalone.json /app/packages/dsh-integration/image/standalone.json
RUN mkdir -p /data/skills && chown bun:bun /data/skills
ARG MOTHERSHIP_VERSION
ARG MOTHERSHIP_GIT_REVISION
ENV MOTHERSHIP_VERSION=${MOTHERSHIP_VERSION} MOTHERSHIP_GIT_REVISION=${MOTHERSHIP_GIT_REVISION}
EXPOSE 3000 3001
USER bun
CMD ["bun", "app/server/main.ts"]

FROM nginx:1.28-alpine AS web
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /app/app/web/dist /usr/share/nginx/html
