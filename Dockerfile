# Local and server image for SiteLedger. This file does not deploy anything.
FROM node:20-alpine

WORKDIR /app
RUN apk add --no-cache openssl

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN ./node_modules/.bin/prisma generate && npm run build

ENV NODE_ENV=production
ENV PORT=43123
EXPOSE 43123

# Migrations run before the server starts. Seed is a separate command.
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && npm start"]
