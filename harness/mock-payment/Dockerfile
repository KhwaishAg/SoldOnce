# Built with the harness folder as context: docker build -f mock-payment/Dockerfile harness
FROM node:22-alpine
WORKDIR /harness
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY mock-payment/src ./mock-payment/src
USER node
EXPOSE 4000
CMD ["npx", "ts-node", "--transpile-only", "mock-payment/src/server.ts"]
