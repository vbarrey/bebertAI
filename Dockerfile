FROM node:22-alpine AS build

WORKDIR /app

# To compile better-sqlite3 (read by scripts/migrate-sqlite-to-postgres.ts only) when its prebuilt binary cannot be
# downloaded from GitHub.
RUN apk add --no-cache python3 make g++

COPY package*.json ./
RUN npm ci

COPY . .

RUN npx prisma generate

# The build reaches no database (the pages read it per request): an address for the configuration to load.
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build npm run build && npm prune --omit=dev

FROM node:22-alpine

WORKDIR /app

# OCR: Tesseract (fra, eng, deu, rus data) and Poppler's pdftoppm to render PDF pages as images.
# pg_dump and pg_restore for scripts/backup.ts and scripts/restore.ts, of the server's major version.
RUN apk add --no-cache tesseract-ocr tesseract-ocr-data-fra tesseract-ocr-data-eng tesseract-ocr-data-deu tesseract-ocr-data-rus poppler-utils postgresql17-client

# The worker runs the sources with tsx: the whole project is kept, without the dev dependencies and the npm cache.
COPY --from=build /app /app

EXPOSE 3000

CMD ["sh", "./docker/start-docker.sh"]
