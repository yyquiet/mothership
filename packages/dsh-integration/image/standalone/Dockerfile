FROM node:@NODE_VERSION@-bookworm
WORKDIR /app
RUN mkdir data && chown node:node . data
USER node
COPY --chown=node:node . .
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 node deploy.mjs runtime
ENTRYPOINT ["node","deploy.mjs","container"]
