FROM --platform=${BUILDPLATFORM} node:24@sha256:8530f76a96d88820d288761f022e318970dda93d01536919fbc16076b7983e63 AS build

WORKDIR /opt/node_app

ARG TARGETARCH
ARG NPM_CONFIG_REGISTRY=https://registry.npmmirror.com

COPY . .

# do not ignore optional dependencies:
# Error: Cannot find module @rollup/rollup-linux-x64-gnu
RUN --mount=type=cache,target=/root/.cache/yarn \
    npm config set registry "${NPM_CONFIG_REGISTRY}" && \
    yarn config set registry "${NPM_CONFIG_REGISTRY}" && \
    sed -i \
      -e "s#https://registry.yarnpkg.com#${NPM_CONFIG_REGISTRY}#g" \
      -e "s#https://registry.npmjs.org#${NPM_CONFIG_REGISTRY}#g" \
      yarn.lock && \
    npm_config_registry=${NPM_CONFIG_REGISTRY} \
    npm_config_target_arch=${TARGETARCH} \
    yarn --frozen-lockfile --registry "${NPM_CONFIG_REGISTRY}" --network-timeout 120000

ARG NODE_ENV=production
ARG VITE_APP_LOCAL_STORAGE_BACKEND_URL
ARG VITE_APP_WS_SERVER_URL

ENV NODE_ENV=${NODE_ENV}
ENV VITE_APP_LOCAL_STORAGE_BACKEND_URL=${VITE_APP_LOCAL_STORAGE_BACKEND_URL}
ENV VITE_APP_WS_SERVER_URL=${VITE_APP_WS_SERVER_URL}

RUN npm_config_target_arch=${TARGETARCH} yarn build:app:docker

FROM nginx:stable-alpine-slim@sha256:2c605dbeab79a6b2a63340474fe58119d0ef95bdc4b1f41df0aa689659b3d13b

COPY --from=build /opt/node_app/excalidraw-app/build /usr/share/nginx/html
COPY docker/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY scripts/docker-entrypoint/40-runtime-config.sh /docker-entrypoint.d/40-runtime-config.sh
RUN chmod +x /docker-entrypoint.d/40-runtime-config.sh

HEALTHCHECK CMD wget -q -O /dev/null http://localhost || exit 1
