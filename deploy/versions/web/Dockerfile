# Build from the repository root. Only public source and lockfiles enter these stages.
# Vite and tsc run on Node; Bun (same version as the lockfiles) installs and runs scripts.
ARG BUN_VERSION=1.4.4
FROM oven/bun:${BUN_VERSION}-slim AS bun

FROM node:22-bookworm-slim AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
ARG RELEASE_VERSION
ARG RELEASE_TARGET_ID
ARG BUSINESS_ADMIN_PUBLIC_URL
ENV VITE_RELEASE_VERSION=${RELEASE_VERSION} \
    VITE_RELEASE_TARGET_ID=${RELEASE_TARGET_ID}
COPY packages/admin-ui/package.json packages/admin-ui/package.json
COPY packages/admin-ui/src packages/admin-ui/src
COPY xyuno-backend/packages/xinyuzhou-contracts/package.json xyuno-backend/packages/xinyuzhou-contracts/bun.lock xyuno-backend/packages/xinyuzhou-contracts/index.mjs xyuno-backend/packages/xinyuzhou-contracts/
COPY xyuno-backend/packages/xinyuzhou-contracts/runtime xyuno-backend/packages/xinyuzhou-contracts/runtime
COPY xyuno-business-admin/package.json xyuno-business-admin/bun.lock xyuno-business-admin/
COPY xyuno-service-admin/package.json xyuno-service-admin/bun.lock xyuno-service-admin/
RUN cd xyuno-backend/packages/xinyuzhou-contracts && bun install --frozen-lockfile
RUN cd xyuno-business-admin && bun install --frozen-lockfile
COPY xyuno-business-admin/src xyuno-business-admin/src
COPY xyuno-business-admin/public xyuno-business-admin/public
COPY xyuno-business-admin/index.html xyuno-business-admin/tsconfig.json xyuno-business-admin/vite.config.ts xyuno-business-admin/
RUN cd xyuno-business-admin && bun run build
COPY xyuno-service-admin/src xyuno-service-admin/src
COPY xyuno-service-admin/public xyuno-service-admin/public
COPY xyuno-service-admin/index.html xyuno-service-admin/tsconfig.json xyuno-service-admin/vite.config.ts xyuno-service-admin/
RUN if [ "$RELEASE_VERSION" = v1 ]; then \
      VITE_BUSINESS_ADMIN_URL="$BUSINESS_ADMIN_PUBLIC_URL" node -e 'const u=new URL(process.env.VITE_BUSINESS_ADMIN_URL); if (!["http:","https:"].includes(u.protocol)||u.username||u.password||u.pathname!=="/"||u.search||u.hash) throw new Error("BUSINESS_ADMIN_PUBLIC_URL must be the public business admin origin")' && \
      cd xyuno-service-admin && bun install --frozen-lockfile && \
      VITE_BUSINESS_ADMIN_URL="$BUSINESS_ADMIN_PUBLIC_URL" bun run build; \
    else mkdir -p xyuno-service-admin/dist; fi
COPY deploy/versions/web /web-config
RUN cp "/web-config/${RELEASE_VERSION}.conf" /web-config/version.conf && \
    sed -i "s/__RELEASE_TARGET_ID__/${RELEASE_TARGET_ID}/g" /web-config/version.conf

FROM nginx:1.28-alpine AS web
COPY --from=build /app/xyuno-business-admin/dist /usr/share/nginx/html/business
COPY --from=build /app/xyuno-service-admin/dist /usr/share/nginx/html/service
COPY --from=build /web-config/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /web-config/version.conf /etc/nginx/version.conf
COPY --from=build /web-config/proxy.conf /etc/nginx/proxy.conf
COPY --from=build /web-config/websocket.conf /etc/nginx/websocket.conf
EXPOSE 8080 8081
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["nginx", "-g", "daemon off;"]
