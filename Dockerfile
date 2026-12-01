FROM node:22-bookworm-slim
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3 sqlite3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
RUN CI=1 pnpm install --frozen-lockfile
COPY . .
ARG VITE_AGROHUB_REMOTE_AI_ENABLED=false
ENV VITE_AGROHUB_REMOTE_AI_ENABLED=$VITE_AGROHUB_REMOTE_AI_ENABLED
RUN pnpm build && install -d -o node -g node /app/data/db /app/data/uploads /app/data/backups
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
USER node
CMD ["node", "dist/index.js"]
