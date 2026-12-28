# Build each SERVICE as a separate image. Both installation and native checks
# execute on the selected target platform; no host node_modules enter the image.
FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS package
ARG SERVICE
WORKDIR /source
COPY scripts/package-server.ts scripts/package-server.ts
COPY services/${SERVICE}/package.json services/${SERVICE}/bun.lock services/${SERVICE}/
COPY services/${SERVICE}/src services/${SERVICE}/src
COPY services/xinyuzhou-api/package.json services/xinyuzhou-api/package.json
COPY services/xinyuzhou-api/src services/xinyuzhou-api/src
COPY services/xinyuzhou-api/backend/db/schema.sql services/xinyuzhou-api/backend/db/schema.sql
COPY services/xinyuzhou-api/backend/auth/email-schema.sql services/xinyuzhou-api/backend/auth/email-schema.sql
COPY services/xinyuzhou-api/backend/billing/002_billing.sql services/xinyuzhou-api/backend/billing/002_billing.sql
COPY services/xinyuzhou-api/backend/product/schema.sql services/xinyuzhou-api/backend/product/schema.sql
COPY services/xinyuzhou-api/backend/assets services/xinyuzhou-api/backend/assets
COPY services/xinyuzhou-api/backend/migrations services/xinyuzhou-api/backend/migrations
COPY services/service-admin-server/migrations services/service-admin-server/migrations
COPY packages/xinyuzhou-contracts/package.json packages/xinyuzhou-contracts/index.mjs packages/xinyuzhou-contracts/
COPY packages/xinyuzhou-contracts/runtime packages/xinyuzhou-contracts/runtime
COPY packages/xinyuzhou-service-rules/package.json packages/xinyuzhou-service-rules/
COPY packages/xinyuzhou-service-rules/src packages/xinyuzhou-service-rules/src
RUN bun run scripts/package-server.ts "$SERVICE" /output \
    && mkdir /release && tar -xzf "/output/$SERVICE.tgz" -C /release --strip-components=1

FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS dependencies
WORKDIR /app
COPY --from=package /release/ ./
RUN bun install --production --frozen-lockfile --ignore-scripts --network-concurrency 8 \
    && bun -e 'import sharp from "sharp"; import { strict as assert } from "node:assert"; const bytes=await sharp({create:{width:2,height:2,channels:3,background:"red"}}).png().toBuffer(); assert.equal((await sharp(bytes).metadata()).width,2); await import("@xinyuzhou/contracts"); await import("@xinyuzhou/service-rules/service-apis"); await import("@xinyuzhou/service-rules/rules"); console.log("Linux native sharp, contracts and service-rules verified", process.platform, process.arch);'

FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS runtime
WORKDIR /app
COPY --from=dependencies --chown=bun:bun /app/ ./
ENV NODE_ENV=production \
    CLIENT_SERVER_HOST=0.0.0.0 \
    BUSINESS_ADMIN_SERVER_HOST=0.0.0.0 \
    SERVICE_ADMIN_HOST=0.0.0.0
USER bun
STOPSIGNAL SIGTERM
CMD ["bun", "run", "start"]
