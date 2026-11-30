FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 BAAS_CLOUD=1 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npx playwright install --with-deps chromium && chmod -R a+rX /ms-playwright && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
RUN BAAS_CLOUD=0 node dist/recon/browser-smoke.js
EXPOSE 8080
CMD ["node", "dist/server/server.js"]
