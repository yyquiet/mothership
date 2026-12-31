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

FROM node:24.23.0-bookworm-slim AS appearance
WORKDIR /build
COPY packages/plugins/package.json /build/inspection-package.json
# The Host runs the same bounded archive inspection as the platform, with its exact parser dependencies.
RUN node --input-type=commonjs -e "const d=require('./inspection-package.json').dependencies;require('child_process').execFileSync('npm',['install','--no-save','esbuild@0.25.12',...['acorn','acorn-walk','eslint-scope','resolve.exports','semver','tar-stream','yaml'].map(k=>k+'@'+d[k])],{stdio:'inherit'})"
COPY packages/api/package.json packages/api/client.ts packages/api/contracts.ts packages/api/error-params.ts /build/node_modules/@mothership/api/
COPY packages/plugins/package.json packages/plugins/contracts.ts packages/plugins/source-code.ts /build/node_modules/@mothership/plugins/
COPY packages/plugins/diagnostics.ts packages/plugins/composition.ts packages/plugins/components.ts /build/node_modules/@mothership/plugins/
COPY packages/plugins/src/services /build/node_modules/@mothership/plugins/src/services/
ARG DSH_VERSION
COPY packages/dsh-integration/versions /build/packages/dsh-integration/versions
COPY packages/dsh-integration/image /build/packages/dsh-integration/image
COPY packages/dsh-integration/contracts.ts packages/dsh-integration/language-sync.ts packages/dsh-integration/plugin-compatibility.ts packages/dsh-integration/build.mjs /build/packages/dsh-integration/
COPY --from=catalog /tmp/catalog.json /build/packages/dsh-integration/dist/plugin-image-catalog.json

COPY packages/ui/package.json /build/node_modules/@mothership/ui/package.json
COPY packages/ui/src /build/node_modules/@mothership/ui/src/
RUN node --input-type=module -e "import { resolveTarget, implementation, checkCatalog } from './packages/dsh-integration/build.mjs';const t = resolveTarget(); checkCatalog(t); await (await implementation(t)).buildManagedClients('/opt/mothership')"

# Test probes run a local staged bundle without a control plane.
FROM native AS probes
# The released adapter exposes PiAiAdapter; compile its shipped profile resolver
# against the same installed DSH packages rather than duplicating its model defaults.
RUN modules="$(npm root -g)/@deepseek-ai/dsh/node_modules" \
 && npm exec --yes --package esbuild@0.25.12 -- esbuild \
      "$modules/@deepseek-ai/dsh-llm-pi-ai/src/config.ts" --bundle --packages=external \
      --platform=node --format=esm --outfile=/opt/mothership/pi-ai-config.mjs
COPY packages/dsh-integration/image/injection.json packages/dsh-integration/image/*.mjs /opt/mothership/
COPY packages/dsh-integration/image/relay.mjs /opt/mothership/probe-runtime.mjs
COPY packages/dsh-integration/__tests__/probe-relay.mjs /opt/mothership/relay.mjs
COPY packages/dsh-integration/image/skills /opt/mothership/skills
COPY --from=appearance /opt/mothership/ /opt/mothership/
COPY --from=catalog /probe/ /probe/
COPY --from=catalog /tmp/catalog.json /tmp/catalog.json
USER node
RUN node --experimental-import-meta-resolve /probe/runtime-plugin-manager.mjs --build-catalog --catalog > /tmp/observed.json && cmp /tmp/catalog.json /tmp/observed.json
USER root

FROM native AS cloud-base
LABEL io.mothership.dsh.bootstrap-api="1"
COPY packages/dsh-integration/image/bootstrap.mjs packages/dsh-integration/image/cloud-*.mjs /opt/mothership/
