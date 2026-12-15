FROM python:3.13.15-slim-bookworm AS build
ARG DEBIAN_MIRROR=http://deb.debian.org
RUN sed -i "s|http://deb.debian.org|$DEBIAN_MIRROR|g" /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends cmake make g++ ca-certificates curl libboost-dev libssl-dev libpq-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/xyuno
COPY apps/gateway apps/gateway
COPY libs/cpp_bridge libs/cpp_bridge
ARG CPP_HTTPLIB_URL=https://codeload.github.com/yhirose/cpp-httplib/tar.gz/refs/tags/v0.54.1
ARG NLOHMANN_JSON_URL=https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
RUN mkdir -p /tmp/httplib /tmp/json && \
    curl --fail --location --connect-timeout 15 --max-time 300 --retry 2 "$CPP_HTTPLIB_URL" | tar -xz -C /tmp/httplib --strip-components=1 && \
    curl --fail --location --connect-timeout 15 --max-time 300 --retry 2 "$NLOHMANN_JSON_URL" -o /tmp/json.tar.xz && \
    python -c 'import tarfile; tarfile.open("/tmp/json.tar.xz").extractall("/tmp", filter="data")' && \
    cmake -S apps/gateway -B /tmp/build -DCMAKE_BUILD_TYPE=Release '-DCMAKE_CXX_FLAGS_RELEASE=-O1 -DNDEBUG' \
      -DFETCHCONTENT_SOURCE_DIR_CPP_HTTPLIB=/tmp/httplib -DFETCHCONTENT_SOURCE_DIR_NLOHMANN_JSON=/tmp/json -DJSON_HEADERS=/tmp/json/include && \
    cmake --build /tmp/build --target lingxin-gateway --parallel 2

FROM python:3.13.15-slim-bookworm
ARG DEBIAN_MIRROR=http://deb.debian.org
RUN sed -i "s|http://deb.debian.org|$DEBIAN_MIRROR|g" /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends libpq5 && rm -rf /var/lib/apt/lists/*
COPY --from=build /tmp/build/lingxin-gateway /usr/local/bin/lingxin-gateway
COPY deploy/docker/start.sh /usr/local/bin/xyuno-start
ENTRYPOINT ["sh", "/usr/local/bin/xyuno-start"]
CMD ["gateway"]
