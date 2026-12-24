# Use an official Node.js runtime as a parent image
FROM node:24-alpine

# Set the working directory in the container
WORKDIR /usr/src/app

# Copy package.json and package-lock.json to the working directory
COPY package*.json ./

# Install exactly the packages from package-lock.json
RUN npm ci

# Bundle app source
COPY . .

# Build the project
RUN npm run build

# Geen EXPOSE: gsheet2helios is een achtergronddienst zonder webserver

# cron jobs met de hand starten: docker exec <container> cron list (src/cron/cron.cli.ts)
RUN printf '#!/bin/sh\nexec node /usr/src/app/dist/cron/cron.cli.js "$@"\n' > /usr/local/bin/cron && chmod +x /usr/local/bin/cron

# Productie: alleen dan wordt er e-mail verstuurd (src/common/omgeving.ts). Pas na de build, anders slaat npm ci de
# devDependencies over
ENV NODE_ENV=production

# Run the app when the container launches
# Docker healthcheck op GET /Health: gezond zolang de heartbeat STATUS_GOED is (src/mqtt/health.server.ts, PORT)
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "require('http').get('http://localhost:'+(process.env.PORT||3000)+'/Health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD [ "npm", "start" ]
