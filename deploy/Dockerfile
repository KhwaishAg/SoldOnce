# The public demo: the whole stack except PostgreSQL in one container, because a free hosting
# plan gives one small container. Local work and the harness still use docker-compose.yml.
# Built with the repository root as context: docker build -f deploy/Dockerfile .
FROM node:22-alpine AS api
WORKDIR /app
COPY apps/api/package.json apps/api/package-lock.json ./
RUN npm ci
COPY apps/api/tsconfig.json apps/api/tsconfig.build.json ./
COPY apps/api/src ./src
RUN npm run build

FROM node:22-alpine AS api-deps
WORKDIR /app
COPY apps/api/package.json apps/api/package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine AS web
WORKDIR /app
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci
COPY apps/web ./
RUN npm run build

# The mock provider and the data generator, compiled: ts-node would cost memory and start-up time.
FROM node:22-alpine AS harness
WORKDIR /harness
COPY harness/package.json harness/package-lock.json harness/tsconfig.json ./
RUN npm ci
COPY harness/mock-payment/src ./mock-payment/src
COPY harness/data-generator/src ./data-generator/src
RUN npx tsc -p . --outDir dist && npm prune --omit=dev

# Same nginx as docker-compose.yml, plus the Node.js binary and the two libraries it needs.
FROM nginx:1.27-alpine
COPY --from=node:22-alpine /usr/local/bin/node /usr/local/bin/node
COPY --from=node:22-alpine /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/
WORKDIR /app
ENV NODE_ENV=production
# The Prisma CLI, used only when there are new migrations to apply.
COPY --from=api /app/node_modules ./migrate/node_modules
COPY apps/api/package.json apps/api/prisma.config.ts ./migrate/
COPY apps/api/prisma ./migrate/prisma
COPY --from=api-deps /app/node_modules ./api/node_modules
COPY --from=api /app/dist ./api/dist
COPY --from=harness /harness/node_modules ./harness/node_modules
COPY --from=harness /harness/dist ./harness/dist
COPY --chown=nginx:nginx harness/reports ./reports
COPY --from=web /app/dist ./web
COPY deploy/nginx.conf deploy/start.mjs ./deploy/
USER nginx
EXPOSE 10000
ENTRYPOINT []
CMD ["node", "deploy/start.mjs"]
