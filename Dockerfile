FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ARG VITE_SUPPORTER_CHECKOUT_URL=
ENV VITE_SUPPORTER_CHECKOUT_URL=$VITE_SUPPORTER_CHECKOUT_URL
ARG VITE_SERVER_CHECKOUT_ENABLED=false
ENV VITE_SERVER_CHECKOUT_ENABLED=$VITE_SERVER_CHECKOUT_ENABLED
RUN npm run lint && npm run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY --from=build /app/server.ts ./server.ts
COPY --from=build /app/server ./server
COPY --from=build /app/src ./src
COPY --from=build /app/public ./public
COPY --from=build /app/extensions ./extensions
USER node
EXPOSE 3000
CMD ["npm", "run", "start"]
