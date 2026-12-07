FROM python:3.11-alpine

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# Création d'un utilisateur sans privilèges (sécurité)
RUN adduser -D -u 1000 -h /app -s /sbin/nologin player

WORKDIR /app

# Copie du Juge en lecture seule pour le joueur
COPY --chown=root:root judge/ /app/judge/
RUN chmod 555 /app/judge && chmod 444 /app/judge/*.py

USER player

# Point d'entrée isolé (-I : ignore PYTHONPATH et site utilisateur)
ENTRYPOINT ["python3", "-I", "-u", "/app/judge/main.py"]
