# Koyeb, Fly.io yoki boshqa Docker hostinglar uchun
FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
COPY client/package*.json ./client/
RUN npm install --omit=dev && npm --prefix client install --include=dev
COPY . .
RUN npm --prefix client run build
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "server/index.js"]
