# The production image (spec 13). The Node.js version is the one of .nvmrc, and a
# test keeps them equal. It takes no build argument and holds no secret: every
# variable of the app is set when the container starts.

FROM node:24-slim AS dependencies
WORKDIR /app
# Installed in the image, so that native binaries such as Argon2 are for Linux.
COPY package.json package-lock.json ./
RUN npm ci

FROM node:24-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
RUN npm run build
# The runtime stage has no tsx and no sources, so the command that deletes old
# conversations is bundled into one file (ADR 0028).
RUN npm run conversations:bundle

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# server.js listens on HOSTNAME, which Docker sets to the container id.
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
# Owned by the user of the app, which writes the cache of Next.js in .next.
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
# Run with `node commands/delete-old-conversations.js`, with DATABASE_URL only.
COPY --from=build --chown=node:node /app/.next/commands ./commands
USER node
EXPOSE 3000
# The exec form, so that Node.js receives the signals (ADR 0029). Migrations do
# not run here.
CMD ["node", "server.js"]
