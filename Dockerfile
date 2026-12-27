# PayPulse: one container serving the metering API and the built web console.
FROM node:22-bookworm-slim
WORKDIR /app

# Build-time value baked into the console (pins the contract the browser checks).
ARG VITE_PAYPULSE_CONTRACT_ID
ENV VITE_PAYPULSE_CONTRACT_ID=${VITE_PAYPULSE_CONTRACT_ID}

COPY backend/package.json backend/package-lock.json backend/
COPY frontend/package.json frontend/package-lock.json frontend/
RUN npm --prefix backend ci && npm --prefix frontend ci

COPY . .
RUN npm --prefix frontend run build && npm --prefix backend run build

ENV NODE_ENV=production
EXPOSE 8787
CMD ["node", "backend/dist/index.js"]
