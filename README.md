# TCB Client Community

Full-stack version of the TCB Financial Advisory client portal  
Domain: **https://tcbclientcommunity.org**

## What this project includes

- **Frontend**: Your existing single-page app (homepage, client portal, admin dashboard, Public News, Client Review History)
- **Backend**: Node.js + Express API
- **Database**: SQLite (file-based, easy on any VPS)
- **Auth**: JWT + bcrypt (register / login / account update)
- **Shared data**: Public News and reviews are stored on the server so every visitor sees the same posts
- **Uploads**: Files stored under `data/uploads/`

### Important change vs pure HTML/localStorage

The original HTML stored everything in the browser’s `localStorage`.  
That means:

- Different devices/browsers could not see the same Public News posts
- Data disappeared when the browser cache was cleared

This project moves clients, submissions, documents, likes, and views to a real database so the site works as a shared community portal.

---

## Requirements

- Node.js **18+**
- A VPS or Node-capable host (DigitalOcean, Linode, Railway, Render, cPanel with Node, etc.)
- Your domain `tcbclientcommunity.org` pointing to the server

---

## Quick start (local)

```bash
cd tcb-client-community
cp .env.example .env
# edit .env — set JWT_SECRET and ADMIN_PASSWORD

npm install
npm start
```

Open http://localhost:3000

Default admin (from `.env`):

- Email: `admin@tcbclientcommunity.org` (or whatever you set in `ADMIN_EMAIL`)
- Password: value of `ADMIN_PASSWORD`

---

## Environment variables

See `.env.example`. Required in production:

| Variable | Purpose |
|----------|---------|
| `JWT_SECRET` | Long random secret for signing tokens |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | First admin account (created if none exists) |
| `PUBLIC_URL` | `https://tcbclientcommunity.org` |
| `PORT` | Usually `3000` (or set by the host) |
| `DATABASE_PATH` | Default `./data/tcb.sqlite` |

Generate a secret:

```bash
openssl rand -hex 48
```

---

## API overview

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/auth/register` | — | Create client account |
| POST | `/api/auth/login` | — | Login (returns JWT) |
| GET | `/api/auth/me` | user | Current user |
| PATCH | `/api/auth/account` | user | Update profile / password |
| GET | `/api/public/news` | — | Approved Public News cards |
| GET | `/api/public/reviews` | — | Approved Client Review History |
| GET | `/api/public/client/:id` | — | Public client profile |
| POST | `/api/public/like/:id` | — | Toggle like (session) |
| POST | `/api/public/view/:id` | — | Count view (session) |
| GET | `/api/me/dashboard` | user | Client dashboard |
| POST | `/api/me/submit` | user | Upload documents (multipart) |
| GET | `/api/admin/*` | admin | Admin CRUD / status / likes |

---

## Deployment on your domain

### 1. Upload the project

Copy the whole `tcb-client-community` folder to the server, for example:

```bash
/var/www/tcbclientcommunity.org/
```

### 2. Install & configure

```bash
cd /var/www/tcbclientcommunity.org
cp .env.example .env
nano .env   # set secrets and PUBLIC_URL=https://tcbclientcommunity.org
npm install --production
mkdir -p data/uploads
```

### 3. Run with a process manager (recommended)

```bash
npm install -g pm2
pm2 start server/index.js --name tcb-community
pm2 save
pm2 startup
```

### 4. Reverse proxy (Nginx example)

```nginx
server {
    listen 80;
    server_name tcbclientcommunity.org www.tcbclientcommunity.org;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name tcbclientcommunity.org www.tcbclientcommunity.org;

    # ssl_certificate /path/to/fullchain.pem;
    # ssl_certificate_key /path/to/privkey.pem;

    client_max_body_size 10M;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Then obtain SSL with Certbot:

```bash
sudo certbot --nginx -d tcbclientcommunity.org -d www.tcbclientcommunity.org
```

### 5. DNS

Point an **A record** for `tcbclientcommunity.org` (and optionally `www`) to your server’s IP.

---

## Frontend note (API integration)

The SPA in `public/index.html` is your original UI.  

For production shared Public News:

1. The backend APIs above are live.
2. The recommended next step is to replace `localStorage` reads/writes in the SPA with `fetch('/api/...')` calls (public news, reviews, login, submit, admin status).

A hybrid mode is possible: keep the current localStorage UI for admin testing, while public pages call `/api/public/news` and `/api/public/reviews` so all visitors share the same posts.

If you want, ask for the **API-wired frontend patch** and it can be applied on top of `public/index.html` so login, upload, and Public News all go through the server automatically.

---

## Security checklist before go-live

- [ ] Change `JWT_SECRET` to a long random value  
- [ ] Change `ADMIN_PASSWORD`  
- [ ] Use HTTPS only  
- [ ] Restrict file types / size (already limited to 8 MB)  
- [ ] Keep `data/` outside public web root (this project already does)  
- [ ] Regular backups of `data/tcb.sqlite` and `data/uploads/`

---

## Project structure

```
tcb-client-community/
├── package.json
├── .env.example
├── README.md
├── server/
│   ├── index.js          # Express entry
│   ├── db.js             # SQLite schema + bootstrap admin
│   ├── middleware/auth.js
│   └── routes/api.js     # All API routes
├── public/
│   └── index.html        # Your SPA UI
└── data/                 # Created at runtime (DB + uploads)
```

---

## Support workflow for Public News

1. Client registers → signs in → **CLIENT UPLOAD** → chooses **Public News** → submits  
2. Admin signs in → opens submission → sets status to **Documents Approved** or **Completed**  
3. Optional: set **Likes** count in the admin drawer  
4. Card appears under **Public news** for every visitor
