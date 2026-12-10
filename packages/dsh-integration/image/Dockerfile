FROM node:24-bookworm-slim AS appearance
WORKDIR /build
RUN npm install --no-save esbuild@0.25.12
COPY packages/ui/package.json /build/node_modules/@mothership/ui/package.json
COPY packages/ui/src /build/node_modules/@mothership/ui/src/
COPY packages/dsh-integration/contracts.ts /build/packages/dsh-integration/contracts.ts
COPY packages/dsh-integration/image/appearance /build/packages/dsh-integration/image/appearance/
RUN node packages/dsh-integration/image/appearance/build.mjs /opt/mothership/appearance
COPY packages/dsh-integration/image/build/client.mjs /build/packages/dsh-integration/image/build/client.mjs
COPY packages/dsh-integration/image/resources /build/packages/dsh-integration/image/resources/
RUN node packages/dsh-integration/image/resources/build.mjs /opt/mothership/resources

COPY packages/plugins/package.json /build/inspection-package.json
# The Host runs the same bounded archive inspection as the platform, with its exact parser dependencies.
RUN node --input-type=commonjs -e "const d=require('./inspection-package.json').dependencies;require('child_process').execFileSync('npm',['install','--no-save','esbuild@0.25.12',...['acorn','acorn-walk','eslint-scope','resolve.exports','semver','tar-stream','yaml'].map(k=>k+'@'+d[k])],{stdio:'inherit'})"
COPY packages/plugins/package.json packages/plugins/contracts.ts packages/plugins/source-code.ts /build/node_modules/@mothership/plugins/
COPY packages/plugins/diagnostics.ts packages/plugins/composition.ts packages/plugins/components.ts /build/node_modules/@mothership/plugins/
COPY packages/plugins/src/services /build/node_modules/@mothership/plugins/src/services/
COPY packages/dsh-integration/plugin-compatibility.ts packages/dsh-integration/plugin-image-catalog.json /build/packages/dsh-integration/
COPY packages/dsh-integration/image/plugin-packager.mjs packages/dsh-integration/image/plugin-installer.mjs packages/dsh-integration/image/plugin-policy.mjs packages/dsh-integration/image/plugin-ledger.mjs /build/packages/dsh-integration/image/
COPY packages/dsh-integration/image/plugin-git.mjs packages/dsh-integration/image/runtime-credential.mjs /build/packages/dsh-integration/image/

COPY packages/dsh-integration/image/plugins /build/packages/dsh-integration/image/plugins/
RUN node packages/dsh-integration/image/plugins/build.mjs /opt/mothership/plugins

FROM node:24-bookworm-slim
# Plugin Manager invokes pnpm directly, including for local tarballs.
RUN npm install --global @deepseek-ai/dsh@0.2.2-rc.5 pnpm@11.28.5 \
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
COPY packages/dsh-integration/image/*.mjs /opt/mothership/
COPY packages/dsh-integration/image/skills /opt/mothership/skills
COPY --from=appearance /opt/mothership/appearance /opt/mothership/appearance
COPY --from=appearance /opt/mothership/resources /opt/mothership/resources
COPY --from=appearance /opt/mothership/plugins /opt/mothership/plugins
ENV DSH_HOME=/data/home DSH_AGENTS_HOME=/data/agents
WORKDIR /opt/mothership
USER root
EXPOSE 3080
ENTRYPOINT ["node", "/opt/mothership/bootstrap.mjs"]
