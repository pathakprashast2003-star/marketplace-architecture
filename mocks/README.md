# API mocks for `dev_server.py`

Local only. Production never reads this folder.

## File names

`mocks/<METHOD>/<path with "/" replaced by "__">.json`

| Request | File |
|---|---|
| `GET /api/me` | `mocks/GET/api__me.json` |
| `POST /api/auth/signout` | `mocks/POST/api__auth__signout.json` |
| `GET /api/inquiries/abc` | `mocks/GET/api__inquiries__[id].json` (a `[name]` segment matches any one segment; an exact file wins) |

`HEAD` uses the `GET` file. The query string is ignored when picking a file.

## File body

```json
{ "status": 200, "body": { "ok": true }, "headers": { "X-Extra": "1" }, "delay_ms": 0 }
```

`status` defaults to 200, `body` to `{}`. Use `delay_ms` (max 10000) to test loading states.

## Variants (other states)

Add `--<variant>` before `.json`, e.g. `mocks/GET/api__me--creator-past_due.json`. A request picks a variant with, in this order:

1. `?mock=<variant>` on the API URL,
2. an `X-Mock: <variant>` header,
3. a `kinlo_mock=<variant>` cookie (set it once in a page test and every fetch on the page uses it).

If the asked-for variant has no file for that route, the default file is used.

`GET /api/me` variants: default = signed out (401 `unauthenticated`), `client`, `admin`, `terms-outdated`,
`creator-onboarding` (role creator, no creator row), `creator-applied`, `creator-rejected`, `creator-approved`,
`creator-trialing`, `creator-active`, `creator-past_due`, `creator-hidden_payment`, `creator-hidden_admin`,
`creator-canceled`.

## Dynamic routes

`POST /api/auth/otp`, `POST /api/auth/verify` (the only right code is `123456`) and `POST|PATCH /api/profile`
(under-18 birth dates get 403 `age_restricted`) are answered in code in `dev_server.py`, because the answer depends
on what was sent. A variant file still overrides them (e.g. `mocks/POST/api__auth__otp--rate_limited.json`).

Anything under `/api/` with no file answers 404 `{"error":"not_mocked"}`: add the file your page needs.
