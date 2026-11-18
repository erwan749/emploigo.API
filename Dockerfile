# Image de l'API EmploiGo : Node.js 24 LTS sur Alpine, dépendances de production seulement,
# exécutée sans les droits root.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-alpine
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
COPY db ./db
COPY openapi ./openapi
RUN mkdir -p /app/data/establishment-images && chown -R node:node /app/data
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/ping > /dev/null || exit 1
CMD ["node", "src/server.js"]
