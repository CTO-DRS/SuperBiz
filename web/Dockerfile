# syntax=docker/dockerfile:1
# SUPERBIZ UNIVERSAL ERP — Multi-Stage Production Dockerfile
# يعمل محلياً أو على خادم مركزي (Linux / Windows Docker Desktop) بدون أي خدمات مدفوعة.

FROM oven/bun:1.3.14-slim AS builder
WORKDIR /app

ENV NEXT_TELEMETRY_DISABLED=1
ENV CI=true

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY prisma ./prisma
RUN DATABASE_URL="file:./build.db" bunx prisma generate

COPY . .
RUN DATABASE_URL="file:./build.db" bun run build

FROM oven/bun:1.3.14-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV DATABASE_URL="file:/data/superbiz.db"

RUN mkdir -p /data

COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=builder /app/node_modules/prisma ./node_modules/prisma

VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["sh", "-c", "bunx prisma migrate deploy && exec bun server.js"]
