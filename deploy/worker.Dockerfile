# Worker de colas (BullMQ) para Railway, Render, Fly o cualquier VPS con Docker.
FROM node:22-slim AS base
WORKDIR /app
ENV NODE_ENV=production
ENV SERVICE_NAME=mueblebot-worker
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY supabase ./supabase
USER node
# Las migraciones se ejecutan como paso de release, no al arrancar cada réplica.
CMD ["node", "--import", "tsx", "src/worker/index.ts"]
