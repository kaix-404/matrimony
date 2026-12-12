# syntax=docker/dockerfile:1

# --- Build stage -------------------------------------------------------------
# NODE_ENV is deliberately NOT set to production here: npm would omit
# devDependencies, and `nest build` needs typescript + @nestjs/cli + prisma.
FROM node:22-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
# Every workspace manifest, so `npm ci` can validate the lockfile. Only the two
# directories copied below are actually built; the others exist for the
# lockfile's sake and get no packages installed.
COPY apps/api/package.json apps/api/
COPY apps/admin/package.json apps/admin/
COPY apps/mobile/package.json apps/mobile/
COPY packages/shared/package.json packages/shared/

# The root package.json's `prepare` and `postinstall` hooks both run on this
# install, and both are scripts in this repository. Without them in the build
# context, `npm ci` dies with MODULE_NOT_FOUND before a single dependency is
# linked: the checkout had them, this partial copy did not, so the API image
# stopped building the day the first hook was added. The whole `scripts/
# directory is copied rather than the two files, so the next hook that lands
# there cannot break this image the same way. Both hooks skip cleanly here:
# there is no git work tree, and no react-native to patch.
COPY scripts ./scripts

# Only the API and shared workspaces are installed. A plain install resolves the
# whole monorepo for a service that runs none of it — Expo and React Native
# alone outweigh the API's own dependencies several times over — and this image
# is built on Render's free plan, where every install minute counts against 500
# a month.
#
# `ci` rather than `install`: the lockfile decides the tree, so the build cannot
# silently resolve a newer package than the repository pins.
#
# --legacy-peer-deps resolves the @types/react@18 vs react-native@0.76.3 peer
# conflict that the lockfile was created with. It is a flag and not `.npmrc`
# because `.npmrc` is not copied in until the source COPY below.
RUN npm ci --workspace @matrimony/api --workspace @matrimony/shared \
    --include-workspace-root --legacy-peer-deps

COPY . .

# CRITICAL: the generated Prisma client is gitignored, so it is absent from a
# fresh clone. Without this step every Prisma type is missing and the API build
# fails with "Cannot find module '../generated/prisma/client'" plus ~74
# cascading implicit-any errors. `prisma generate` needs no database.
RUN npm run prisma:generate -w @matrimony/api

RUN npm run build -w @matrimony/shared
RUN npm run build -w @matrimony/api

# --- Runtime stage -----------------------------------------------------------
FROM node:22-slim AS runner

ENV NODE_ENV=production

WORKDIR /app

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nestjs

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/packages/shared ./packages/shared
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/prisma ./apps/api/prisma
COPY --from=builder /app/apps/api/src/generated/prisma ./apps/api/src/generated/prisma

# `prisma migrate deploy` reads prisma.config.ts on every boot (see CMD below),
# so the config and the root-env loader it imports have to be resolvable inside
# this image. The seed needs no source here: the build emits it to dist/seed/.
COPY --from=builder /app/apps/api/prisma.config.ts ./apps/api/prisma.config.ts
COPY --from=builder /app/apps/api/src/load-env.ts ./apps/api/src/load-env.ts
# @prisma/client (and its runtime deps) live in the API workspace
# node_modules because hoist-limit=0 keeps them out of the root copy.
# Also copy @prisma/client-runtime-utils which is a peer dep of the
# client that npm did not auto-install into the workspace tree.
COPY --from=builder /app/apps/api/node_modules/@prisma/client ./node_modules/@prisma/client
# @prisma/client-runtime-utils is a peer dep of @prisma/client that npm
# with hoist-limit=0 does not auto-install into the workspace tree. Added
# as a direct dependency of @matrimony/api so it lands in root
# node_modules/@prisma/client-runtime-utils and gets copied by the
# root node_modules COPY above — no separate COPY needed.
# (Kept as an explicit no-op reference for clarity; the root COPY handles it.)

USER nestjs

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://localhost:4000/api/v1/health/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# The boot is: migrate -> seed -> serve. Render's pre-deploy command would be the
# natural home for the first two, but it is a paid-plan feature and this service
# is on the free plan, so they ride on the boot instead.
#
# Migrating first is what makes a schema change safe to ship: `migrate deploy`
# applies only migrations the database has not recorded yet, so on an unchanged
# schema it is a no-op that costs about a second. It is fail-closed - a database
# it cannot migrate stops the boot rather than serving a release whose schema is
# older than its code, and a P3005 (unmanaged schema, no migration history) fails
# with a printed baseline procedure instead of a bare error code.
#
# The seed is idempotent too (every write is an upsert on a natural key), so a
# cold start paying for it is cheap, and it never rewrites an existing
# administrator's password.
#
# The seed runs as compiled JavaScript, not through `npm run prisma:seed`.
# `prisma db seed` starts npm, then the Prisma CLI, then `tsx` - and tsx
# transpiles the generated Prisma client, which is TypeScript and large, before
# the seed's first line runs. On a free instance that all happens inside the
# cold-start wait, so it is pure delay. `dist/seed/` is emitted by the build
# (`tsconfig.seed.json`) for exactly this.
#
# HOME is /tmp because the Prisma CLI the migration wrapper starts wants a
# writable cache and the `--system` user has no home directory. The seed needs
# no such thing: plain node writes nothing.
CMD ["sh", "-c", "HOME=/tmp node apps/api/dist/prisma/migrate-deploy.js && node apps/api/dist/seed/prisma/seed.js && exec node apps/api/dist/main.js"]
