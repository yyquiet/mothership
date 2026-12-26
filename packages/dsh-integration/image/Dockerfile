FROM node:24.23.0-bookworm-slim AS appearance
WORKDIR /build
COPY packages/dsh-integration/contracts.ts packages/dsh-integration/visual-theme.ts /build/packages/dsh-integration/
COPY packages/dsh-integration/language-sync.ts /build/packages/dsh-integration/language-sync.ts
COPY packages/dsh-integration/image/api.mjs packages/dsh-integration/image/failure-view.mjs packages/dsh-integration/image/locale.mjs /build/packages/dsh-integration/image/
COPY packages/dsh-integration/image/locales /build/packages/dsh-integration/image/locales/
COPY packages/dsh-integration/image/appearance /build/packages/dsh-integration/image/appearance/
COPY packages/dsh-integration/image/build /build/packages/dsh-integration/image/build/
COPY packages/dsh-integration/image/workbench /build/packages/dsh-integration/image/workbench/
COPY packages/dsh-integration/image/gateway-errors.mjs /build/packages/dsh-integration/image/
COPY packages/dsh-integration/image/resources /build/packages/dsh-integration/image/resources/

COPY packages/plugins/package.json /build/inspection-package.json
# The Host runs the same bounded archive inspection as the platform, with its exact parser dependencies.
RUN node --input-type=commonjs -e "const d=require('./inspection-package.json').dependencies;require('child_process').execFileSync('npm',['install','--no-save','esbuild@0.25.12',...['acorn','acorn-walk','eslint-scope','resolve.exports','semver','tar-stream','yaml'].map(k=>k+'@'+d[k])],{stdio:'inherit'})"
COPY packages/api/package.json packages/api/client.ts packages/api/contracts.ts packages/api/error-params.ts /build/node_modules/@mothership/api/
COPY packages/plugins/package.json packages/plugins/contracts.ts packages/plugins/source-code.ts /build/node_modules/@mothership/plugins/
COPY packages/plugins/diagnostics.ts packages/plugins/composition.ts packages/plugins/components.ts /build/node_modules/@mothership/plugins/
COPY packages/plugins/src/services /build/node_modules/@mothership/plugins/src/services/
COPY packages/dsh-integration/plugin-compatibility.ts packages/dsh-integration/plugin-image-catalog.json /build/packages/dsh-integration/
COPY packages/dsh-integration/image/plugin-packager.mjs packages/dsh-integration/image/plugin-installer.mjs packages/dsh-integration/image/plugin-policy.mjs packages/dsh-integration/image/plugin-ledger.mjs /build/packages/dsh-integration/image/
COPY packages/dsh-integration/image/plugin-git.mjs packages/dsh-integration/image/runtime-credential.mjs /build/packages/dsh-integration/image/

COPY packages/ui/package.json /build/node_modules/@mothership/ui/package.json
COPY packages/ui/src /build/node_modules/@mothership/ui/src/
COPY packages/dsh-integration/image/plugins /build/packages/dsh-integration/image/plugins/
COPY packages/dsh-integration/image/standalone /build/packages/dsh-integration/image/standalone/
COPY packages/dsh-integration/image/app-export /build/packages/dsh-integration/image/app-export/
COPY packages/dsh-integration/image/plugin-check.mjs packages/dsh-integration/image/standalone.mjs packages/dsh-integration/image/ustar.mjs /build/packages/dsh-integration/image/
RUN node --input-type=module -e "import { buildManagedClients } from './packages/dsh-integration/image/build/managed-directory.mjs';await buildManagedClients('/opt/mothership')"

FROM node:24.23.0-bookworm-slim AS native
COPY packages/dsh-integration/plugin-image-catalog.json /tmp/plugin-image-catalog.json
# Plugin Manager invokes pnpm directly, including for local tarballs.
# Resolve native transitive ranges against the reviewed build snapshot.
RUN version="$(node -p "require('/tmp/plugin-image-catalog.json').dshVersion")" \
 && npm install --global --before=2026-12-04T08:58:06Z "@deepseek-ai/dsh@$version" pnpm@11.28.5 \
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

# Test probes run a local staged bundle without a control plane.
FROM native AS probes
# The released adapter exposes PiAiAdapter; compile its shipped profile resolver
# against the same installed DSH packages rather than duplicating its model defaults.
RUN modules="$(npm root -g)/@deepseek-ai/dsh/node_modules" \
 && npm exec --yes --package esbuild@0.25.12 -- esbuild \
      "$modules/@deepseek-ai/dsh-llm-pi-ai/src/config.ts" --bundle --packages=external \
      --platform=node --format=esm --outfile=/opt/mothership/pi-ai-config.mjs
COPY packages/dsh-integration/image/*.mjs /opt/mothership/
COPY packages/dsh-integration/image/relay.mjs /opt/mothership/probe-runtime.mjs
COPY packages/dsh-integration/__tests__/probe-relay.mjs /opt/mothership/relay.mjs
COPY packages/dsh-integration/image/skills /opt/mothership/skills
COPY --from=appearance /opt/mothership/appearance /opt/mothership/appearance
COPY --from=appearance /opt/mothership/workbench /opt/mothership/workbench
COPY --from=appearance /opt/mothership/app-export /opt/mothership/app-export
COPY --from=appearance /opt/mothership/plugin-check.mjs /opt/mothership/plugin-check.mjs
COPY --from=appearance /opt/mothership/resources /opt/mothership/resources
COPY --from=appearance /opt/mothership/plugins /opt/mothership/plugins

FROM native AS cloud-base
LABEL io.mothership.dsh.bootstrap-api="1"
COPY packages/dsh-integration/image/bootstrap.mjs packages/dsh-integration/image/cloud-*.mjs /opt/mothership/
