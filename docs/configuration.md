# Configuration

Configure JamServe before starting it. Paths below are relative to the server directory (`jamserve/` in a source checkout, or the extracted server directory for a release package).

## First-start configuration

1. Copy the first-start template to `data/config/firststart.config.json`, creating the directory first. If you change `JAM_DATA_PATH`, put the file in its `config/` directory instead.
   - **Source checkout:** Use `jamserve/config/firststart.config.dist.json` relative to the repository root.
   - **Release package:** The server archive does not include the template. Obtain it from the source for the same release tag.
2. Edit the JSON file to set an admin username and password and the media folder paths. The template contains example `adminUser` and `roots` entries. Root scan strategies are `auto`, `artistalbum`, `compilation` and `audiobook`.

Admin and roots are initialized only when their respective database tables are empty. Media folders can also be managed through the frontend.

**Security:** The file stores the initial password in plain text. Protect it and change the password after login.

## Environment variables

Set environment variables directly or create `.env` in the server directory using this example:

```dotenv
JAM_DOMAIN=http://localhost:4040
JAM_HOST=127.0.0.1
JAM_PORT=4040
JAM_LOG_LEVEL=info
JAM_DATA_PATH=./data/
JAM_FRONTEND_PATH=../jamberry/dist/
JAM_JWT_SECRET=<64-or-more-random-characters>
JAM_SESSION_SECRET=<different-64-or-more-random-characters>
JAM_JWT_MAXAGE="15 minutes"
JAM_JWT_REFRESH_MAXAGE="30 days"
JAM_SESSION_MAXAGE="30 days"
JAM_SESSION_ABSOLUTE_MAXAGE="1 year"
JAM_ALLOWED_COOKIE_DOMAINS=http://localhost:4040,http://localhost:4200
# Only disable secure cookies for local HTTP development.
JAM_SESSION_COOKIE_SECURE=false
JAM_SESSION_TRUST_PROXY=false
JAM_DB_DIALECT=sqlite
```

- Generate two different random secrets with `openssl rand -hex 32`; each must be at least 64 characters long.
- Set `JAM_FRONTEND_PATH` to the built JamBerry directory: `../jamberry/dist/` for a source checkout or `../jamberry` for the sibling release-package layout.
- For deployment, use HTTPS and configure the public URL and cookie origins accordingly. Only disable secure cookies for local HTTP development.

## Database

The example uses SQLite for development. Use PostgreSQL for multi-user deployments:

```dotenv
JAM_DB_DIALECT=postgres
JAM_DB_NAME=jam
JAM_DB_USER=jam
JAM_DB_PASSWORD=<database-password>
JAM_DB_HOST=127.0.0.1
JAM_DB_PORT=5432
# Alternatively, use the directory containing the PostgreSQL socket:
# JAM_DB_SOCKET=/var/run/postgresql/
```

## Other settings

- `JAM_DOMAIN` is the public server URL; `JAM_HOST` and `JAM_PORT` control the listening address.
- `JAM_ALLOWED_COOKIE_DOMAINS` is a comma-separated list of allowed origins. Secure session cookies default to enabled; set `JAM_SESSION_TRUST_PROXY=true` only when the first reverse proxy is trusted.
- The max age settings accept durations such as `15 minutes` or `1 day`; an absent, invalid or `0` value uses the default. `JAM_JWT_MAXAGE` is the lifetime of a JWT access token (default 15 minutes); clients renew it at `POST /auth/refresh` with the refresh token returned by the login, which is replaced on every use. `JAM_JWT_REFRESH_MAXAGE` is how long an unused refresh token stays valid (default 30 days, `never` for no limit). `JAM_SESSION_MAXAGE` is the idle time of a session cookie, extended with every request (default one year). `JAM_SESSION_ABSOLUTE_MAXAGE` ends any login, cookie or refresh token, that long after it started (default one year, `never` for no limit). With both set to `never`, clients that renew their token stay logged in until they log out; the JWT itself still expires after `JAM_JWT_MAXAGE`. `JAM_MIN_PASSWORD_LENGTH` defaults to 10.
- `JAM_LYRICS_WRITE_SIDECAR=false` disables writing fetched lyrics alongside media files. Existing sidecars are not overwritten.
- Optional service credentials include `JAM_ACOUSTID_API_KEY`, `JAM_LASTFM_API_KEY`, `JAM_DISCOGS_API_TOKEN`, `JAM_LRCLIB_API_KEY` and `JAM_LRCLIB_APP_ID`.

## Upgrading to short-lived JWTs

- JWT access tokens now expire after `JAM_JWT_MAXAGE`, 15 minutes by default, and `0` no longer means "never expires". Before, an unset value meant one year. API clients that log in with `jwt: true` must renew their token at `POST /auth/refresh`, otherwise they are logged out when the token expires. The bundled web client and the generated client templates do this automatically.
- Logins cannot live longer than `JAM_SESSION_ABSOLUTE_MAXAGE`, counted from the original login. Existing sessions older than that end on their first use after the upgrade; set it to `never` to keep them.
