FROM node:22-bookworm-slim

WORKDIR /app

# Puppeteer's bundled Chromium is a real browser and needs these shared libraries to launch.
# The font packages cover the Latin/Cyrillic/CJK scripts a translated PDF might need to render.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates unzip \
    fonts-liberation fonts-dejavu-core fonts-noto-core fonts-noto-cjk \
    libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcups2 libdbus-1-3 libdrm2 \
    libgbm1 libgtk-3-0 libnspr4 libnss3 libx11-6 libx11-xcb1 libxcb1 libxcomposite1 \
    libxdamage1 libxext6 libxfixes3 libxrandr2 libxkbcommon0 libxshmfence1 \
  && rm -rf /var/lib/apt/lists/*

# Installed separately from the rest of the source so `npm ci` (and the Chromium download it
# triggers) is only re-run when package.json/package-lock.json actually change.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["npm", "start"]
