FROM node:24-bookworm-slim
RUN npm install --global @deepseek-ai/dsh@0.2.2-rc.5 \
 && npm install --prefix /opt/mothership --omit=dev ws@8.21.0 \
 && mkdir -p /data/home /data/workspace && chown -R node:node /data
# The released adapter exposes PiAiAdapter; compile its shipped profile resolver
# against the same installed DSH packages rather than duplicating its model defaults.
RUN modules="$(npm root -g)/@deepseek-ai/dsh/node_modules" \
 && ln -s "$modules/@deepseek-ai" /opt/mothership/node_modules/@deepseek-ai \
 && ln -s "$modules/@earendil-works" /opt/mothership/node_modules/@earendil-works \
 && npm exec --yes --package esbuild@0.25.12 -- esbuild \
      "$modules/@deepseek-ai/dsh-llm-pi-ai/src/config.ts" --bundle --packages=external \
      --platform=node --format=esm --outfile=/opt/mothership/pi-ai-config.mjs
COPY *.mjs /opt/mothership/
ENV DSH_HOME=/data/home DSH_AGENTS_HOME=/data/agents
WORKDIR /opt/mothership
USER root
EXPOSE 3080
ENTRYPOINT ["node", "/opt/mothership/bootstrap.mjs"]
