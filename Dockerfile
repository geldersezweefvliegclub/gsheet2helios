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
CMD [ "npm", "start" ]
