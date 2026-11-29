#!/bin/sh
set -eu
# Only operator configuration controls origins; browser paths cannot select peers.
: "${RELAY_ORIGIN:?Explicit relay origin required}"
: "${RELAY_PORT:?Explicit relay port required}"
case "$RELAY_PORT" in 8084|9190) ;; *) echo 'Invalid relay port' >&2; exit 1;; esac
case "$RELAY_ORIGIN" in http://host.docker.internal:18084|http://host.docker.internal:19190|http://service-admin:8184) ;; *) echo 'Unregistered local relay origin' >&2; exit 1;; esac
cat > /etc/nginx/conf.d/default.conf <<NGINX
map \$http_upgrade \$connection_upgrade { default upgrade; '' close; }
server {
 listen $RELAY_PORT;
 location / {
  proxy_pass $RELAY_ORIGIN;
  proxy_http_version 1.1;
  proxy_set_header Upgrade \$http_upgrade;
  proxy_set_header Connection \$connection_upgrade;
  proxy_set_header Authorization \$http_authorization;
  proxy_set_header Cookie '';
  proxy_hide_header Set-Cookie;
  proxy_read_timeout 75s;
 }
}
NGINX
exec nginx -g 'daemon off;'
