# Options Surface

Interactive 3D views of crypto option chains from [Derive](https://derive.xyz):

- **Greeks surface**: strike × days to expiry × delta / gamma / vega / theta / rho, calls or puts.
- **Volatility surface**: strike (or log-moneyness `ln(K/F)`) × days to expiry × implied vol, using the
  out-of-the-money side at each strike.

Every asset with an option market on Derive is available from the asset picker (BTC, ETH, SOL, HYPE,
XRP, ZEC, NVDA, US100, US500, XAUT, WTI and others); the list comes from `get_all_currencies` at runtime,
so newly listed assets appear automatically.

## Run

```bash
pnpm install
pnpm dev        # http://localhost:5173
pnpm test       # unit tests (chain assembly, gridding, schema parsing)
pnpm build
pnpm preview    # serve the production build, with the same /api/derive proxy
```

## Deploy

Import the GitHub repo in Vercel and keep the detected Vite defaults. `vercel.json` rewrites
`/api/derive/*` to `https://api.derive.xyz/v3/public/*`, so no serverless function or env vars are needed.

## Data sources

Everything comes from Derive's public REST API (`https://api.derive.xyz/v3/public/<method>`, no auth).

| Data | Method | Notes |
|---|---|---|
| Strikes and expiries | `get_all_instruments` | `instrument_type: "option"`, `expired: false`, `page_size: 1000`; inactive instruments are dropped. |
| Greeks, IV, mark, forward | `get_tickers` | `expiry_date` (YYYYMMDD) is required for options, so one call per expiry. Compact keys: `option_pricing.{d,g,v,t,r,i,bi,ai,f,m,df}`. |
| Spot price | `get_currency` | Header stat and strike-window centre. |
| Asset list | `get_all_currencies` | Currencies whose `option` field is non-null. |

Greeks are Derive's own (Black-76 on the forward, per 1-coin contract): vega in USD per vol point,
theta in USD per day. Derive rounds greeks to 5 decimals, so on very low-priced assets (e.g. PUMP)
vega and theta can be exactly 0; the app says so instead of drawing a flat surface. Assets with a
single listed expiry (currently CC, ADA, VVV) are drawn as a curve, since a surface needs two expiries.

Derive doesn't send CORS headers for arbitrary origins, so the browser calls `/api/derive/*` and the
server forwards it to Derive: the Vite dev/preview server locally (`vite.config.ts`) and a rewrite on
Vercel (`vercel.json`).

Tickers refresh every 30s; instruments every 5 minutes.
