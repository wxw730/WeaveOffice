# syntax=docker/dockerfile:1.7

ARG NODE_IMAGE=node:24-bookworm-slim
ARG NGINX_IMAGE=nginx:stable-alpine

FROM ${NODE_IMAGE} AS workspace

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/collaboration/package.json apps/collaboration/package.json
COPY apps/conversion/package.json apps/conversion/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/auth/package.json packages/auth/package.json
COPY packages/collaboration-core/package.json packages/collaboration-core/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/document-export/package.json packages/document-export/package.json
COPY packages/document-import/package.json packages/document-import/package.json
COPY packages/document-versions/package.json packages/document-versions/package.json
COPY packages/documents/package.json packages/documents/package.json
COPY packages/files/package.json packages/files/package.json
COPY packages/object-storage/package.json packages/object-storage/package.json
COPY packages/office-conversion/package.json packages/office-conversion/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/sharing/package.json packages/sharing/package.json
COPY packages/spreadsheet-export/package.json packages/spreadsheet-export/package.json
COPY packages/spreadsheet-import/package.json packages/spreadsheet-import/package.json
COPY scripts/patch-univer-context-menu.mjs scripts/patch-univer-context-menu.mjs
COPY scripts/patch-univer-document-segment-models.mjs scripts/patch-univer-document-segment-models.mjs
COPY scripts/patch-univer-icon-ref.mjs scripts/patch-univer-icon-ref.mjs
COPY scripts/patch-univer-sheet-image-size.mjs scripts/patch-univer-sheet-image-size.mjs
COPY scripts/patch-univer-ui-scope.mjs scripts/patch-univer-ui-scope.mjs

RUN npm ci --no-audit --no-fund

COPY . .

FROM workspace AS verified

RUN npm run verify:univer-installation \
    && npm run typecheck \
    && npm run typecheck:server

FROM verified AS web-build

RUN npm run build --workspace=@weaveoffice/web

FROM ${NGINX_IMAGE} AS web

RUN chown -R nginx:nginx /etc/nginx /usr/share/nginx/html /var/cache/nginx

COPY --chown=nginx:nginx deploy/container/nginx.conf /etc/nginx/nginx.conf
COPY --chown=nginx:nginx deploy/container/collaboration-upstreams.conf /etc/nginx/collaboration-upstreams.conf
COPY --from=web-build --chown=nginx:nginx /app/dist/web /usr/share/nginx/html

USER nginx

# 8081 仅限集群内控制请求；公网 Service/Ingress 只开放 8080。
EXPOSE 8080 8081

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --quiet --output-document=- http://127.0.0.1:8080/healthz >/dev/null || exit 1

ENTRYPOINT []
CMD ["nginx", "-g", "daemon off;"]

FROM ${NODE_IMAGE} AS node-runtime

WORKDIR /app

# Share verified dependencies (including tsx and workspace links) across services
# without inheriting the npm cache or the rest of the build workspace.
COPY --from=verified /app/package.json /app/tsconfig.json ./
COPY --from=verified /app/node_modules ./node_modules
COPY --from=verified /app/packages ./packages

FROM node-runtime AS api

COPY --from=verified /app/apps/api ./apps/api
# The Kubernetes migration Job uses the API image.
COPY --from=verified /app/scripts/migrate-database.ts ./scripts/migrate-database.ts

ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    API_PORT=3000

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/ready').then((response) => { if (!response.ok) process.exit(1) }).catch(() => process.exit(1))"]

CMD ["node", "--env-file-if-exists=/etc/weaveoffice/server.env", "--import", "tsx", "apps/api/src/main.ts"]

FROM node-runtime AS collaboration

COPY --from=verified /app/apps/collaboration ./apps/collaboration

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=1234

USER node

EXPOSE 1234

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:1234/ready').then((response) => { if (!response.ok) process.exit(1) }).catch(() => process.exit(1))"]

CMD ["node", "--env-file-if-exists=/etc/weaveoffice/server.env", "--import", "tsx", "apps/collaboration/src/main.ts"]

FROM node-runtime AS conversion

COPY --from=verified /app/apps/conversion ./apps/conversion

ENV NODE_ENV=production CONVERSION_HOST=0.0.0.0 CONVERSION_PORT=3001
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3001/ready').then((response) => { if (!response.ok) process.exit(1) }).catch(() => process.exit(1))"]
CMD ["node", "--env-file-if-exists=/etc/weaveoffice/conversion.env", "--import", "tsx", "apps/conversion/src/main.ts"]
