FROM python:3.13.15-slim-bookworm AS control
WORKDIR /opt/xyuno
COPY apps/webui/requirements.txt /tmp/requirements.txt
ARG PIP_INDEX_URL=https://pypi.org/simple
RUN pip install --no-cache-dir -r /tmp/requirements.txt
COPY apps/webui apps/webui
COPY libs/py_client libs/py_client
COPY tools/build_active_bundle.py tools/build_active_bundle.py
RUN ln -s apps/webui webui
COPY deploy/docker/start.sh /usr/local/bin/xyuno-start
ENTRYPOINT ["sh", "/usr/local/bin/xyuno-start"]
CMD ["control"]

FROM node:22-bookworm-slim AS webapp2
WORKDIR /opt/xyuno
COPY packages/xinyuzhou-contracts packages/xinyuzhou-contracts
RUN npm --prefix packages/xinyuzhou-contracts ci --omit=dev
COPY webapp2/package*.json webapp2/
RUN npm --prefix webapp2 ci
COPY webapp2 webapp2
COPY webapp/public/stories webapp/public/stories
COPY webapp/src/data/legal.json webapp/src/data/legal.json
RUN npm --prefix webapp2 run build && npm --prefix webapp2 prune --omit=dev
COPY deploy/docker/start.sh /usr/local/bin/xyuno-start
ENTRYPOINT ["sh", "/usr/local/bin/xyuno-start"]
COPY deploy/docker/seed-app-login.mjs deploy/docker/seed-app-login.mjs
CMD ["webapp2"]
