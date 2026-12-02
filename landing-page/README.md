# rmmbr Landing Page

Static site and InstantDB service token manager for [rmmbr](https://github.com/uriva/rmmbr).

## Stack

- Vite + React + TypeScript
- Tailwind CSS v4 (`@tailwindcss/vite`)
- InstantDB (`@instantdb/react`) for `/tokens` auth and token management

## Development

```sh
npm install
npm run dev
```

## Build & Typecheck

```sh
npm run typecheck
npm run build
```

## Configure the Token Manager

The landing page includes a token manager at `/tokens`.

Set your Instant app id in `landing-page/.env.local`:

```sh
VITE_INSTANT_APP_ID=your-instant-app-id
```

Without this variable, the token manager cannot authenticate or write token
hashes to InstantDB.

## Configure the Get Started link

The landing page "Get Started" buttons use `VITE_INSTANTDB_APP_URL`. If omitted,
it defaults to `/tokens`.

Create `landing-page/.env.local` with:

```sh
VITE_INSTANTDB_APP_URL=https://your-instantdb-app.example.com
```
