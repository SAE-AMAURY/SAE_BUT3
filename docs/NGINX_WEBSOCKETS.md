# Configuration Nginx & WebSockets (`wss://`) — CodeArena (`#66`)

Ce guide complète la mise en place initiale décrite dans [DEPLOYMENT.md](./DEPLOYMENT.md) pour activer le routage **Socket.io en HTTPS (`wss://`)** sur la VM Oracle Cloud (Oracle Linux 9) lors du déploiement `v0.2`.

---

## 1. Point d'attention Certbot

Lors du premier déploiement (`v0.1`), `certbot --nginx` a modifié `/etc/nginx/conf.d/codearena.conf` sur la VM pour y ajouter les blocs SSL (`listen 443 ssl`, chemins `/etc/letsencrypt/...`) et la redirection HTTP → HTTPS.

**Toujours sauvegarder la configuration active avant intervention :**
```bash
sudo cp /etc/nginx/conf.d/codearena.conf /etc/nginx/conf.d/codearena.conf.bak
```

### Méthode A (recommandée) — Redéployer depuis le dépôt puis réappliquer Certbot
```bash
sudo cp /opt/codearena/deploy/nginx/codearena.conf /etc/nginx/conf.d/codearena.conf
sudo sed -i 's/CODEARENA_DOMAIN/<VOTRE_DOMAINE>.duckdns.org/g' /etc/nginx/conf.d/codearena.conf

# Réattache le certificat Let's Encrypt existant sans en régénérer un nouveau
sudo certbot install --nginx --cert-name <VOTRE_DOMAINE>.duckdns.org
```
*(Alternative si `--cert-name` diffère : `sudo certbot --nginx -d <VOTRE_DOMAINE>.duckdns.org --reinstall`.)*

### Méthode B — Édition ciblée sur la VM
1. Ajouter en tête de `/etc/nginx/conf.d/codearena.conf` (hors du bloc `server`) :
   ```nginx
   map $http_upgrade $connection_upgrade {
       default upgrade;
       ''      close;
   }
   ```
2. Dans le bloc `server` écoutant sur `443 ssl`, s'assurer que le bloc `location /socket.io/` suivant est présent :
   ```nginx
   location /socket.io/ {
       proxy_pass http://127.0.0.1:3000;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection $connection_upgrade;
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $remote_addr;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
       proxy_buffering off;
       proxy_read_timeout 86400s;
       proxy_send_timeout 86400s;
   }
   ```

---

## 2. Validation SELinux & rechargement Nginx

```bash
# Doit afficher : httpd_can_network_connect --> on
sudo getsebool httpd_can_network_connect

# Tester la syntaxe puis recharger sans coupure
sudo nginx -t
sudo systemctl reload nginx
```

---

## 3. Recette `wss://` et polling Socket.io en HTTPS

À exécuter une fois le serveur Socket.io (`v0.2`) démarré sur le backend :

1. **Test du handshake HTTP long-polling (`https://`)** :
   ```bash
   curl -i "https://<VOTRE_DOMAINE>.duckdns.org/socket.io/?EIO=4&transport=polling"
   ```
   Attendu : code `HTTP/2 200` (ou `HTTP/1.1 200 OK`) contenant un payload Socket.io avec `"sid"`.

2. **Test de l'upgrade WebSocket (`101 Switching Protocols`)** :
   ```bash
   curl -i -N \
     -H "Connection: Upgrade" \
     -H "Upgrade: websocket" \
     -H "Host: <VOTRE_DOMAINE>.duckdns.org" \
     -H "Origin: https://<VOTRE_DOMAINE>.duckdns.org" \
     -H "Sec-WebSocket-Key: $(openssl rand -base64 16)" \
     -H "Sec-WebSocket-Version: 13" \
     "https://<VOTRE_DOMAINE>.duckdns.org/socket.io/?EIO=4&transport=websocket"
   ```
   Attendu : réponse `HTTP/1.1 101 Switching Protocols` avec `Upgrade: websocket` et `Connection: upgrade`.

3. **Vérification navigateur (DevTools → Network → WS)** :
   - Ouvrir l'application en `https://<VOTRE_DOMAINE>.duckdns.org`.
   - Vérifier une requête `wss://<VOTRE_DOMAINE>.duckdns.org/socket.io/?EIO=4&transport=websocket` en statut `101`.
   - Laisser la connexion ouverte plus de `60s` (grâce à `proxy_read_timeout 86400s` et `proxy_send_timeout 86400s`) et vérifier l'absence d'erreur `504` ou de reconnexion intempestive.
