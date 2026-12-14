# Guide de déploiement — CodeArena sur Oracle Cloud (Oracle Linux 9.8 `aarch64`)

Ce guide couvre les issues **#65 (Configuration VPS)** et **#66 (Reverse-proxy Nginx & SSL)** pour une VM Oracle Cloud Free Tier ARM Ampere A1 (`aarch64`) sous **Oracle Linux Server 9.8** avec l'utilisateur par défaut `opc`.

---

## 1. Prérequis : Nom de domaine (DuckDNS)

Let's Encrypt ne délivre pas de certificat SSL pour une adresse IP nue. Si aucun domaine n'est disponible :

1. Créer un compte gratuit sur [https://www.duckdns.org/](https://www.duckdns.org/).
2. Créer un sous-domaine (ex. `codearena-sae.duckdns.org`) et renseigner l'**IP publique** de la VM Oracle Cloud.
3. Vérifier depuis un terminal que le DNS résout bien l'IP de la VM :
   ```bash
   getent hosts codearena-sae.duckdns.org
   ```

---

## 2. Pare-feu Oracle Cloud (Console OCI — VCN)

Dans la console Oracle Cloud :
1. Aller dans **Networking → Virtual Cloud Networks → `<votre-VCN>` → `<votre-Subnet>` → Security Lists → Default Security List**.
2. Ajouter deux **Ingress Rules** :
   - **HTTP** : Source CIDR `0.0.0.0/0`, IP Protocol `TCP`, Destination Port Range `80`
   - **HTTPS** : Source CIDR `0.0.0.0/0`, IP Protocol `TCP`, Destination Port Range `443`
3. Vérifier que les ports **`5432`** (PostgreSQL) et **`3000`** (Node.js) ne sont **pas** ouverts.

---

## 3. Pare-feu OS (`firewalld`) sur la VM

En SSH (PuTTY) sur la VM :

```bash
sudo firewall-cmd --permanent --add-service=http
sudo firewall-cmd --permanent --add-service=https
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
```

---

## 4. Installation des paquets système, Node.js et Docker

```bash
# Mise à jour et outils de base + Nginx + SELinux tools
sudo dnf update -y
sudo dnf install -y git curl nginx policycoreutils-python-utils dnf-plugins-core

# Activer CodeReady Builder + EPEL 9 officiel pour Certbot
sudo dnf config-manager --set-enabled ol9_codeready_builder
sudo dnf install -y https://dl.fedoraproject.org/pub/epel/epel-release-latest-9.noarch.rpm
sudo dnf install -y certbot python3-certbot-nginx

# Node.js 20 LTS
sudo dnf module enable -y nodejs:20
sudo dnf install -y nodejs
node -v && npm -v

# Docker CE + plugin Compose
sudo dnf config-manager --add-repo https://download.docker.com/linux/rhel/docker-ce.repo
sudo dnf install -y --allowerasing docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker opc
```

> **Important :** Se déconnecter puis se reconnecter en SSH (ou exécuter `newgrp docker`) pour que l'appartenance au groupe `docker` prenne effet.

---

## 5. Clonage du dépôt dans `/opt/codearena`

Cloner dans `/opt/codearena` (et non `/home/opc`) évite les blocages SELinux pour Nginx :

```bash
sudo mkdir -p /opt/codearena
sudo chown opc:opc /opt/codearena
git clone https://github.com/SAE-AMAURY/SAE_BUT3.git /opt/codearena
cd /opt/codearena
```

*(Si vous déployez une branche spécifique avant le merge sur `main`, faire `git checkout <branche>`.)*

---

## 6. Création du `.env` de production sécurisé

Copier `.env.dist` et générer des secrets forts :

```bash
cd /opt/codearena
cp .env.dist .env
chmod 600 .env

# Générer un mot de passe BDD et un JWT_SECRET aléatoires
openssl rand -base64 24
openssl rand -hex 64
```

Éditer `/opt/codearena/.env` (`nano .env` ou `vi .env`) avec les valeurs suivantes (en remplaçant les secrets et le domaine) :

```env
NODE_ENV=production

DB_HOST=127.0.0.1
DB_USER=codearena
DB_PASSWORD=<MOT_DE_PASSE_GENERE_OPENSSL>
DB_NAME=codearena_db
DB_PORT=5432

JWT_SECRET=<JWT_SECRET_HEX_64_GENERE_OPENSSL>

BACKEND_PORT=3000
FRONTEND_PORT=5173

CORS_ORIGIN=https://<VOTRE_DOMAINE>.duckdns.org

SANDBOX_ENABLED=true
SANDBOX_IMAGE=codearena-sandbox:latest
SANDBOX_TIMEOUT_MS=5000
SANDBOX_MEMORY_LIMIT=128m
SANDBOX_CPU_CORES=0.5
SANDBOX_PIDS_LIMIT=64
SANDBOX_MAX_OUTPUT_BYTES=1048576

# Multijoueur & Timers (v0.2+)
MATCH_CODING_TIMER_SECONDS=120
MATCH_ROUND_TIMER_SECONDS=60
MATCH_RECONNECT_GRACE_SECONDS=30
MATCHMAKING_TIMEOUT_MS=30000
```

> Vérifier que `docker-compose.yml` lie bien PostgreSQL à `127.0.0.1:${DB_PORT:-5432}:5432` : Docker contourne `firewalld` via `iptables`, donc ce binding local est indispensable pour fermer le port `5432` vers l'extérieur.

---

## 7. Démarrage de PostgreSQL, build Sandbox & Frontend

```bash
cd /opt/codearena

# 1. Démarrer PostgreSQL (lié uniquement sur 127.0.0.1:5432)
docker compose up -d postgres

# 2. Construire l'image Docker sandbox (Python 3.11 Alpine ARM64)
docker build -t codearena-sandbox:latest ./sandbox

# 3. Installer les dépendances et builder le frontend
npm --prefix backend ci --omit=dev
npm --prefix frontend ci
npm --prefix frontend run build
```

---

## 8. Service `systemd` du backend Node.js

```bash
sudo cp /opt/codearena/deploy/systemd/codearena-backend.service /etc/systemd/system/codearena-backend.service
sudo systemctl daemon-reload
sudo systemctl enable --now codearena-backend
sudo systemctl status codearena-backend --no-pager
```

Tester localement le backend :

```bash
curl -s http://127.0.0.1:3000/health
```

---

## 9. Configuration Nginx + SELinux (Oracle Linux 9)

```bash
# Autoriser Nginx à se connecter au backend local (127.0.0.1:3000)
sudo setsebool -P httpd_can_network_connect 1

# Donner le contexte SELinux httpd_sys_content_t aux fichiers statiques du frontend
sudo semanage fcontext -a -t httpd_sys_content_t "/opt/codearena/frontend/dist(/.*)?"
sudo restorecon -Rv /opt/codearena/frontend/dist

# Installer la config Nginx et remplacer le nom de domaine
sudo cp /opt/codearena/deploy/nginx/codearena.conf /etc/nginx/conf.d/codearena.conf
sudo sed -i 's/CODEARENA_DOMAIN/<VOTRE_DOMAINE>.duckdns.org/g' /etc/nginx/conf.d/codearena.conf

# Désactiver l'éventuel vhost par défaut sur le port 80 s'il entre en conflit, puis valider
sudo nginx -t
sudo systemctl enable --now nginx
```

---

## 10. Activation HTTPS via Certbot (Let's Encrypt)

```bash
sudo certbot --nginx -d <VOTRE_DOMAINE>.duckdns.org
```

Certbot génère le certificat, configure la redirection automatique HTTP → HTTPS et planifie le renouvellement. Tester le renouvellement automatique :

```bash
sudo certbot renew --dry-run
```

---

## 11. Vérifications de recette et sécurité

1. **Port 5432 fermé vers l'extérieur** (doit afficher `127.0.0.1:5432`, jamais `0.0.0.0:5432` ou `*:5432`) :
   ```bash
   ss -tulpn | grep 5432
   ```
2. **Redirection HTTP → HTTPS et endpoint `/health`** :
   ```bash
   curl -I http://<VOTRE_DOMAINE>.duckdns.org
   curl -s https://<VOTRE_DOMAINE>.duckdns.org/health
   ```
3. **Restriction CORS** (une origine tierce ne doit pas recevoir `Access-Control-Allow-Origin`) :
   ```bash
   curl -i -s -H "Origin: https://evil.example" https://<VOTRE_DOMAINE>.duckdns.org/health | grep -i access-control || echo "CORS bloqué comme attendu"
   ```
4. **Interface Web** : ouvrir `https://<VOTRE_DOMAINE>.duckdns.org` dans le navigateur, naviguer entre les vues, rafraîchir une route SPA et vérifier la console réseau.

---

## 12. Procédure de mise à jour ultérieure (`v0.2` / `v1.0`)

Le volume Docker `pgdata` conserve les données PostgreSQL entre les redémarrages : **ne jamais exécuter `task db:reset` ou `docker compose down -v` en production**.

1. **Sauvegarde préventive de la base de données** :
   ```bash
   mkdir -p /opt/codearena/backups
   docker exec codearena_postgres pg_dump -U codearena -d codearena_db > "/opt/codearena/backups/codearena_$(date +%F_%H%M%S).sql"
   ```

2. **Récupération du code et mise à jour des variables `.env`** :
   ```bash
   cd /opt/codearena
   git pull
   diff -u .env.dist .env || true
   ```
   Compléter `/opt/codearena/.env` avec les nouvelles variables éventuelles (notamment `MATCH_CODING_TIMER_SECONDS`, `MATCH_ROUND_TIMER_SECONDS`, `MATCH_RECONNECT_GRACE_SECONDS`, `MATCHMAKING_TIMEOUT_MS` à partir de `v0.2`).

3. **Application des migrations BDD idempotentes (sans perte de `pgdata`)** :
   ```bash
   cd /opt/codearena
   npm --prefix backend ci --omit=dev
   task db:migrate
   # (ou sans go-task sur la VM : node /opt/codearena/backend/db/migrate.js)
   ```

4. **Rebuild Frontend / Sandbox & redémarrage des services** :
   ```bash
   npm --prefix frontend ci
   npm --prefix frontend run build
   sudo restorecon -Rv /opt/codearena/frontend/dist
   docker build -t codearena-sandbox:latest ./sandbox
   sudo systemctl restart codearena-backend
   sudo systemctl reload nginx
   ```

### Spécificités par jalon
- **Passage `v0.2` (Multijoueur)** : vérifier la présence des variables de timer dans `/opt/codearena/.env`, déployer la configuration Nginx avec `location /socket.io/` (`wss://`), tester `nginx -t` puis valider la connexion WebSocket.
- **Passage `v1.0` (Finale)** : exécuter `task db:migrate` pour les évolutions ELO/missions, vérifier l'ensemble de la recette sécurité (`#67` : rate-limit, sandbox, scans).
