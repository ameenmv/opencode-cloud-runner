FROM docker.n8n.io/n8nio/n8n:latest

# Hugging Face Spaces runs containers as UID 1000 (which matches the `node` user in n8n's image)
USER root
RUN mkdir -p /home/node/.n8n && chown -R 1000:1000 /home/node/.n8n

USER node

# Hugging Face Spaces routes traffic to port 7860
ENV N8N_PORT=7860 \
    N8N_LISTEN_ADDRESS=0.0.0.0 \
    N8N_PROTOCOL=https \
    N8N_PROXY_HOPS=1 \
    N8N_USER_FOLDER=/home/node/.n8n \
    N8N_DIAGNOSTICS_ENABLED=false \
    N8N_PERSONALIZATION_ENABLED=false \
    N8N_RUNNERS_ENABLED=true \
    N8N_BLOCK_ENV_ACCESS_IN_NODE=false \
    GENERIC_TIMEZONE=Africa/Cairo \
    TZ=Africa/Cairo

EXPOSE 7860

CMD ["n8n", "start"]
