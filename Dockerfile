FROM node:24-bookworm-slim AS node-base
WORKDIR /app
COPY package.json package-lock.json ./

FROM node-base AS backend
RUN npm ci --omit=dev
COPY server ./server
COPY shared ./shared
COPY database/migrations ./database/migrations
USER node

FROM node-base AS build-web
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:stable-alpine AS gateway
COPY --from=build-web /app/dist /usr/share/nginx/html
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
