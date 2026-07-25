FROM node:22-bookworm-slim

WORKDIR /app

# Puppeteer's own Chrome-for-Testing download has no Linux/arm64 build, so on an ARM host it
# silently fetches an x86_64 binary that can't execute (surfaces as a cryptic "syntax error" when
# the shell tries to run the unexecutable ELF as a script). Use Debian's native chromium package
# instead, which apt resolves to the right architecture on its own.
# The font packages cover the Latin/Cyrillic/CJK scripts a translated PDF might need to render.
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    fonts-liberation fonts-dejavu-core fonts-noto-core fonts-noto-cjk \
  && rm -rf /var/lib/apt/lists/*

ENV PUPPETEER_SKIP_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

# Installed separately from the rest of the source so `npm ci` is only re-run when
# package.json/package-lock.json actually change.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["npm", "start"]
