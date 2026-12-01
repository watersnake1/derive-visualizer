# Options Surface

Interactive 3D views of crypto option chains from [Derive](https://derive.xyz):

- **Greeks surface**: strike × days to expiry × delta / gamma / vega / theta / rho, calls or puts.
- **Volatility surface**: strike (or log-moneyness `ln(K/F)`) × days to expiry × implied vol, using the
  out-of-the-money side at each strike.

BTC only for now; every query is keyed by currency so more assets are a dropdown entry away.

## Run

```bash
pnpm install
pnpm dev        # http://localhost:5173
pnpm test       # unit tests (chain assembly, gridding, schema parsing)
pnpm build
```

## Data sources

Everything comes from Derive's public REST API (`https://api.derive.xyz/v3/public/<method>`, no auth).

| Data | Method | Notes |
|---|---|---|
| Strikes and expiries | `get_all_instruments` | `instrument_type: "option"`, `expired: false`, `page_size: 1000`; inactive instruments are dropped. |
| Greeks, IV, mark, forward | `get_tickers` | `expiry_date` (YYYYMMDD) is required for options, so one call per expiry. Compact keys: `option_pricing.{d,g,v,t,r,i,bi,ai,f,m,df}`. |
| Spot price | `get_currency` | Header stat and strike-window centre. |

Greeks are Derive's own (Black-76 on the forward, per 1-coin contract): vega in USD per vol point,
theta in USD per day.

Derive doesn't send CORS headers for arbitrary origins, so the browser calls `/api/derive/*` and the
Vite dev server proxies it (see `vite.config.ts`). A production deployment needs an equivalent proxy.

Tickers refresh every 30s; instruments every 5 minutes.
