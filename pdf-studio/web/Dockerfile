FROM node:22-alpine
ENV NEXT_TELEMETRY_DISABLED=1
ARG PDF_API_URL=http://127.0.0.1:8000
ENV PDF_API_URL=${PDF_API_URL}
WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .
RUN npm run build
USER node
EXPOSE 3000
CMD ["npm", "run", "start", "--", "--hostname", "0.0.0.0"]