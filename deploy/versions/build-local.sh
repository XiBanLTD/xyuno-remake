#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
for service in client-server business-admin-server service-admin-server; do
 docker build --platform linux/amd64 -f xyuno-backend/deploy/containers/Dockerfile --build-arg SERVICE="$service" -t "xyuno-$service:versions-base" xyuno-backend
done
for pair in 'client client-server' 'business business-admin-server' 'platform service-admin-server'; do
 set -- $pair
 docker build --platform linux/amd64 -f deploy/versions/runtime/Dockerfile --build-arg SERVICE="$2" --build-arg RELEASE_VERSION=v1 -t "xyuno-v1-$1:local" .
done
docker build --platform linux/amd64 -f deploy/versions/runtime/Dockerfile --build-arg SERVICE=business-admin-server --build-arg RELEASE_VERSION=v0 -t xyuno-v0-orders:local .
docker build -f deploy/versions/relay/Dockerfile -t xyuno-local-relay:local .
for version in v0 v1; do
 docker build --platform linux/amd64 -f deploy/versions/web/Dockerfile --build-arg RELEASE_VERSION="$version" --build-arg RELEASE_TARGET_ID="$version-local-docker" --build-arg BUSINESS_ADMIN_PUBLIC_URL=http://v1.localhost:22801 -t "xyuno-$version-web:local" .
done
