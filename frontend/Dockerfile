FROM node:22-alpine AS build

WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/public ./public
COPY frontend/src ./src
RUN npm run build

FROM nginx:1.27-alpine
ENV NGINX_MODE=compose
COPY frontend/nginx.conf /etc/nginx/templates-custom/compose.conf
COPY frontend/nginx.ecs.conf /etc/nginx/templates-custom/ecs.conf
COPY frontend/10-render-nginx.sh /docker-entrypoint.d/10-render-nginx.sh
RUN sed -i 's/\r$//' /docker-entrypoint.d/10-render-nginx.sh \
 && chmod +x /docker-entrypoint.d/10-render-nginx.sh \
 && cp /etc/nginx/templates-custom/compose.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
