# The Superset app's sidecar: one service for every organization that installs the app.
FROM public.ecr.aws/docker/library/node:22-slim AS base
RUN npm install -g pnpm@11.5.0
ENV LEFTHOOK=0
WORKDIR /app

FROM base AS builder
COPY package.json pnpm-lock.yaml .npmrc ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm run build
RUN pnpm prune --prod

FROM base AS runner
ENV NODE_ENV=production
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
EXPOSE 3031 5452
CMD ["node", "dist/main.js"]
