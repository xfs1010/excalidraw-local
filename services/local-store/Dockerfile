FROM node:24-alpine

WORKDIR /opt/local-store

COPY package.json ./
COPY server.mjs ./

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8081
ENV EXCALIDRAW_LOCAL_STORE_DIR=/data

EXPOSE 8081

CMD ["node", "server.mjs"]
