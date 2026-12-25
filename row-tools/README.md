# row-tools

Safe, local-only Discord **own-token** helper for Via / userscripts.

- No external API
- No token upload
- Runs only on `discord.com`

## Files

| File | Purpose |
|------|---------|
| `row-token.js` | Core logic (required by userscript) |
| `row-token.user.js` | Via / Tampermonkey installer |

## Install (Via)

1. Install userscript support in Via
2. Add script from `row-token.user.js` (or paste its header + `@require`)
3. Open https://discord.com/app
4. Console → run: `__rowToken()`

## Fallback

Network tab → filter `api` → Request Headers → `authorization`

Repo: https://github.com/mo7amadps/row-tools
