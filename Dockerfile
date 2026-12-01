# syntax=docker/dockerfile:1

# ---- Stage 1: builder ----
# Compiles TypeScript and generates the Prisma Client.
FROM node:20-alpine AS builder
WORKDIR /app

# Prisma's query engine needs OpenSSL on Alpine.
RUN apk add --no-cache openssl

COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci

COPY . .
RUN npx prisma generate
RUN npm run build

# ---- Stage 2: runtime ----
# Minimal production image: compiled JS + prod deps + generated Prisma Client only.
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

RUN apk add --no-cache openssl

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Prisma Client is generated into node_modules by `prisma generate`; `npm ci --omit=dev`
# above does not run generate (the `prisma` CLI is a devDependency), so copy the
# already-generated client from the builder stage instead of regenerating it here.
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma/client ./node_modules/@prisma/client
COPY --from=builder /app/dist ./dist
COPY prisma ./prisma

RUN addgroup -S appgroup && adduser -S appuser -G appgroup
USER appuser

# Cloud Run injects PORT (defaults to 8080) and expects the container to listen on it.
EXPOSE 8080

CMD ["node", "dist/index.js"]
