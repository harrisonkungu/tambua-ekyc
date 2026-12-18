# Development-only test harness. Built and run only through docker-compose.devtools.yml
# under the "devtools" profile. No dependencies: Node built-ins only.
FROM node:20-alpine
WORKDIR /app
COPY server.mjs ./
COPY public ./public
# Test cases are mounted at /app/cases by compose so new cases need no rebuild.
RUN mkdir -p /app/cases && chown -R node:node /app
USER node
EXPOSE 8099
CMD ["node", "server.mjs"]
