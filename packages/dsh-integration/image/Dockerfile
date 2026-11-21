FROM node:24-bookworm-slim
RUN npm install --global @deepseek-ai/dsh@0.2.2-rc.5 \
 && npm install --prefix /opt/mothership --omit=dev ws@8.21.0 \
 && mkdir -p /data/home /data/workspace && chown -R node:node /data
COPY relay.mjs /opt/mothership/relay.mjs
ENV DSH_HOME=/data/home DSH_AGENTS_HOME=/data/agents
WORKDIR /data/workspace
USER node
EXPOSE 3080
ENTRYPOINT ["node", "/opt/mothership/relay.mjs"]
