# syntax=docker/dockerfile:1

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Żadna z naszych paczek nie potrzebuje skryptów instalacyjnych, a to częsta droga ataku.
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
ENV DATABASE_PATH=/data/gorkaadmin.db
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

# Bot działa jako zwykły użytkownik, a zapisuje tylko do /data.
RUN mkdir /data && chown node:node /data
USER node

# Bez `npm start`: npm nie przekazuje sygnału zatrzymania, a bot musi zdążyć zamknąć bazę.
CMD ["node", "dist/index.js"]
