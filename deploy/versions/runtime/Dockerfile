ARG SERVICE
FROM xyuno-${SERVICE}:versions-base
ARG SERVICE
ARG RELEASE_VERSION
USER root
COPY deploy/versions/runtime /app/release-runtime
RUN case "$RELEASE_VERSION:$SERVICE" in \
      v0:business-admin-server) roles='orders';; \
      v1:client-server) roles='client,worker';; \
      v1:business-admin-server) roles='business';; \
      v1:service-admin-server) roles='platform';; \
      *) echo 'Unsupported release image target' >&2; exit 1;; esac \
    && printf '{"version":"%s","roles":"%s"}\n' "$RELEASE_VERSION" "$roles" > /app/release-runtime/release.json \
    && mkdir -p /data/assets && chown bun:bun /data/assets
USER bun
ENTRYPOINT ["bun", "run", "/app/release-runtime/entry.ts"]
