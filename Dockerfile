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

FROM dependencies AS server
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 MOTHERSHIP_SKILL_ARTIFACT_DIR=/data/skills
COPY app/server ./app/server
COPY app/drizzle ./app/drizzle
RUN mkdir -p /data/skills && chown bun:bun /data/skills
EXPOSE 3000 3001
USER bun
CMD ["bun", "app/server/main.ts"]

FROM nginx:1.28-alpine AS web
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /app/app/web/dist /usr/share/nginx/html
