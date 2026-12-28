# 🛡️ Ubuntu Realtime Server Sentinel

[![Build Status](https://github.com/danieldwipaska/webstring/actions/workflows/ci.yml/badge.svg)](https://github.com/danieldwipaska/webstring/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js Version](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)](https://nodejs.org)

A high-performance, lightweight, open-source real-time server monitoring and threat detection web application built for Ubuntu Linux servers using Node.js, Express, Socket.io, Vite, systeminformation, and MongoDB Atlas.

---

## 🌟 Key Features

1. **Realtime Server Performance Telemetry**:
   - Live stream CPU utilization, RAM usage, Swap, Disk I/O, Network Tx/Rx, and top active processes over WebSockets.
   - Low Overhead Architecture: Live sampling every 2 seconds, MongoDB Atlas persistence every 15 seconds to minimize CPU and DB operations.

2. **Historical Performance & Analytics (Max 30 Days Retention)**:
   - Interactive line graphs for 1 Hour, 24 Hours, 7 Days, and 30 Days.
   - Automatic 30-day data deletion in MongoDB Atlas using TTL Indexes (`expireAfterSeconds: 2592000`).
   - **Manual Purge Button** with safety modal confirmation to clean database history instantly.

3. **Threat, Anomaly & Hack Detection**:
   - Detects CPU load spikes, RAM exhaustion, disk space critical warnings.
   - Identifies suspicious processes (e.g. cryptominers or reverse shell executions).
   - Detects rapid request rate anomalies (potential DDoS or brute-force attack attempts).

4. **Realtime Request Log Viewer**:
   - Terminal-style live stream of incoming HTTP / Nginx access logs.
   - Includes stream pause/resume, search filter (path/IP), and status code level filtering (2xx, 4xx, 5xx) with zero UI freezing.

5. **Remote Agent & Peripheral Monitoring (Universal Push API)**:
   - Monitor any external service, worker, bot, IoT/SBC device (e.g. Raspberry Pi / Orange Pi printer nodes), or remote server via `POST /api/agents/heartbeat` and `POST /api/agents/event` authenticated with `X-Agent-Key`.
   - Supports generic application health statuses, custom `app.metrics`, generic `peripherals` (serial, USB, sensors, etc.), and `printers` (ESC/POS / USB / TCP printers).
   - Works out-of-the-box with [`webstring-agent-sdk`](https://github.com/danieldwipaska/webstring-agent-sdk) for Node.js/TypeScript or any HTTP client (Python, Go, curl, systemd).
   - Optional Discord Webhook & browser desktop notifications for offline nodes, app state transitions, overheating, and custom events.

6. **Clean Minimalist Design System**:
   - Strict UI directives: **No gradients**, **no sparkle icons**, **no marquee scrolling text**, **no section badge tags** (clean developer tool aesthetic).

---

## 🔒 Single Administrator Security Policy & Password Recovery

### Single-User Restriction
To protect server telemetry and administration access, this platform enforces a **Strict Single Administrator Policy**:
- **Registration Restriction**: Only **1 administrator account** can exist in the database.
- Once an initial user is registered, both the web frontend (`/register`) and backend API (`POST /api/auth/register`) automatically block any subsequent registration attempts.
- Registered users can modify their **Username** and **Password** at any time through the **Account Settings** page (`/settings`) after logging in.

### 🔑 Password Reset Procedure (Database Deletion)
If you forget your administrator password or lose access to your account:
1. Connect directly to your MongoDB database using `mongosh` CLI or **MongoDB Compass**.
2. Remove the existing user document from the `users` collection:
   ```javascript
   // MongoDB Shell Command
   use ubuntu-monitor
   db.users.deleteMany({})
   ```
3. After the collection is cleared, the system will automatically re-open the registration form (`/register`), allowing you to register a fresh administrator account with a new username and password.

---

## 🚀 Quick Start (Development)

1. **Clone & Install Dependencies**:
   ```bash
   npm install
   ```

2. **Configure Environment Variables**:
   Copy `.env.example` to `.env` and fill in your MongoDB Atlas connection string:
   ```bash
   cp .env.example .env
   ```

3. **Run Application**:
   - Full Dev Stack (Backend + Vite Frontend):
     ```bash
     npm run dev:all
     ```
   - Server Only:
     ```bash
     npm run dev
     ```

   Open `http://localhost:3000` in your browser.

---

## 🔧 Production Deployment on Ubuntu Server (systemctl + Nginx)

### 1. Build Frontend Artifacts
```bash
npm run build
```

### 2. Configure Systemd Service (`systemctl`)
Create a new service file at `/etc/systemd/system/ubuntu-monitor.service`:

```ini
[Unit]
Description=Webstring Realtime Server Sentinel Service
After=network-online.target mongod.service
Wants=network-online.target

[Service]
Type=simple
User=www-data
Group=www-data
WorkingDirectory=/var/www/webstring
EnvironmentFile=/var/www/webstring/.env
Environment=PATH=/opt/node20/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=3004
ExecStart=/opt/node20/bin/node /var/www/webstring/server/index.js
Restart=always
RestartSec=10
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

Enable and start the service:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now ubuntu-monitor
sudo systemctl status ubuntu-monitor
```

### 3. Configure Nginx Reverse Proxy
Create an Nginx configuration file at `/etc/nginx/sites-available/ubuntu-monitor`:

```nginx
server {
    listen 80;
    server_name monitor.your-domain.com;

    access_log /var/log/nginx/monitor-access.log;

    # Static Built Frontend
    location / {
        root /var/www/webstring/dist;
        try_files $uri $uri/ /index.html;
    }

    # REST API Proxy
    location /api/ {
        proxy_pass http://127.0.0.1:3004/api/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # WebSockets Proxy for Realtime Telemetry
    location /socket.io/ {
        proxy_pass http://127.0.0.1:3004/socket.io/;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "Upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
        proxy_read_timeout 86400s;
        proxy_send_timeout 86400s;
    }
}
```

Enable and reload Nginx:
```bash
sudo ln -s /etc/nginx/sites-available/ubuntu-monitor /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

---

## 🍃 MongoDB Atlas 30-Day TTL Retention & Manual Purge

All telemetry documents written to MongoDB Atlas include a 30-day TTL index:
- Collection `metrichistories`: TTL Index on `timestamp` (`expireAfterSeconds: 2592000`).
- Collection `securityalerts`: TTL Index on `timestamp` (`expireAfterSeconds: 2592000`).
- Collection `requestlogs`: TTL Index on `timestamp` (`expireAfterSeconds: 2592000`).

To manually purge historical data at any time:
1. Go to the **Analisis History** page in the web interface.
2. Click **Hapus Data Manual**.
3. Select your desired retention range and confirm in the popup modal.

---

## 🔌 Remote Agent Integration API (Universal)

Any codebase (Node.js, Python, Go, Rust, bash/curl, or embedded Orange Pi / Raspberry Pi services) can report telemetry to Webstring:

1. Set `AGENT_API_KEY` (and optionally `DISCORD_WEBHOOK_URL`) in Webstring's `.env`.
2. Send periodic heartbeats to `POST /api/agents/heartbeat` with header `X-Agent-Key: <AGENT_API_KEY>`:

```json
{
  "nodeId": "worker-eu-1",
  "name": "Queue Worker EU-1",
  "system": {
    "cpuLoad": 14.2,
    "cpuTempC": 48.5,
    "memoryUsedMb": 512,
    "memoryTotalMb": 2048,
    "memoryPercentage": 25,
    "diskPercentage": 40,
    "uptimeSeconds": 86400,
    "hostname": "worker-01",
    "platform": "linux",
    "arch": "arm64"
  },
  "app": {
    "name": "my-service",
    "version": "1.2.0",
    "uptimeSeconds": 3600,
    "healthStatus": "online",
    "lastError": "",
    "metrics": {
      "activeJobs": 4,
      "queuedJobs": 12
    }
  },
  "peripherals": [
    {
      "slot": "serial-1",
      "kind": "serial",
      "label": "USB Modem",
      "path": "/dev/ttyUSB0",
      "connected": true
    }
  ]
}
```

> Specialized printer nodes (e.g., Orange Pi receipt printers) can also send `printers: [...]` and print counters (`totalPrints`, `failedPrints`, `lastPrintAt`, `lastPrintError`).

3. Report immediate operational events to `POST /api/agents/event`:

```json
{
  "nodeId": "worker-eu-1",
  "type": "JOB_FAILED",
  "severity": "high",
  "title": "Job Processing Failed",
  "description": "Upstream API timed out after 5000ms",
  "details": {
    "queue": "outbound",
    "jobId": "job-429"
  }
}
```

---

## 🤝 Contributing, Code of Conduct & Security

We welcome all contributions to **Ubuntu Realtime Server Sentinel**!
- Please read our [Contributing Guidelines](CONTRIBUTING.md) to get started with setup and Pull Requests.
- Review our [Code of Conduct](CODE_OF_CONDUCT.md) before participating.
- Check our [Security Policy](SECURITY.md) for reporting security vulnerabilities responsibly.

---

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

