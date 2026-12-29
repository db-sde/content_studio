# The knowledge base's sync job (README.md). Only what the server needs: src/ has the settings it shares with the screens.
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server ./server
COPY src ./src
USER node
CMD ["node", "server/job.js"]
