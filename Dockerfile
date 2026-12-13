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

# Run the app when the container launches
# Docker healthcheck op GET /Health: gezond zolang de heartbeat STATUS_GOED is (src/mqtt/health.server.ts, HEALTH_PORT)
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "require('http').get('http://localhost:'+(process.env.HEALTH_PORT||3000)+'/Health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD [ "npm", "start" ]
