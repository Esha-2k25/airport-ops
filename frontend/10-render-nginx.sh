#!/bin/sh
set -eu
MODE="${NGINX_MODE:-compose}"
OPS_UPSTREAM="${OPERATIONS_UPSTREAM:-operations_api:8001}"
AN_UPSTREAM="${ANALYTICS_UPSTREAM:-analytics_service:8004}"
DNS_RESOLVER="${NGINX_RESOLVER:-$(awk '/^nameserver/{print $2; exit}' /etc/resolv.conf)}"
if [ -z "$DNS_RESOLVER" ]; then
  DNS_RESOLVER="127.0.0.11"
fi

if [ "$MODE" = "ecs" ]; then
  cp /etc/nginx/templates-custom/ecs.conf /etc/nginx/conf.d/default.conf
else
  sed \
    -e "s|__DNS_RESOLVER__|${DNS_RESOLVER}|g" \
    -e "s|__OPS_UPSTREAM__|${OPS_UPSTREAM}|g" \
    -e "s|__AN_UPSTREAM__|${AN_UPSTREAM}|g" \
    /etc/nginx/templates-custom/compose.conf > /etc/nginx/conf.d/default.conf
fi
