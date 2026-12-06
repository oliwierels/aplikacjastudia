# Etap 1: instalacja zależności. Pełny obraz node:22 ma python3/make/g++,
# gdyby better-sqlite3 musiał się skompilować (brak gotowej binarki).
FROM node:22 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Etap 2: lekki obraz uruchomieniowy.
# Działa jako root, bo wolumen Railway jest montowany z właścicielem root.
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY public ./public
EXPOSE 3000
CMD ["node", "src/server.js"]
