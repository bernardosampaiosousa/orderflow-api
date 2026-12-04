FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
RUN npm run docs:install
COPY tsconfig*.json ./
COPY src ./src
RUN npm run build

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S app && adduser -S app -G app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/.swagger-ui/node_modules/swagger-ui-dist ./.swagger-ui/node_modules/swagger-ui-dist
COPY scripts ./scripts
COPY database ./database
USER app
EXPOSE 3000
CMD ["node", "dist/server.js"]
