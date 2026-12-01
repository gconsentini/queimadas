FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
ENV PORT=3000 DB_PATH=/app/data/queimadas.db
EXPOSE 3000
CMD ["npm", "start"]
