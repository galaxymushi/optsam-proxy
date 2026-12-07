# optsam-proxy

Proxy ndogo ya Node.js inayohifadhi `X-Optsam-Key` upande wa server. App za Flutter zinatuma picha kwa proxy hii; proxy ndiyo inaongeza key na kuipeleka kwa API ya Optsam. Key haiko kwenye APK.

```
Flutter app  --(picha, hakuna key)-->  optsam-proxy  --(picha + X-Optsam-Key)-->  Optsam API
```

## Mahitaji

- Node.js 20 au zaidi
- Key ya Optsam (`OPTSAM_API_KEY`)

Hakuna dependencies za npm. `node_modules` haihitajiki.

## Kuendesha

1. Nakili `.env.example` kuwa `.env` na weka key:

   ```powershell
   Copy-Item .env.example .env
   ```

2. Weka `OPTSAM_API_KEY` ndani ya `.env` (na `UPSTREAM_URL` kama imebadilika).

3. Endesha:

   ```powershell
   node --env-file=.env server.js
   ```

   Au ukiwa umeweka environment variable mwenyewe:

   ```powershell
   $env:OPTSAM_API_KEY="key-yako"
   node server.js
   ```

Server itasikiliza `http://localhost:8787` (au `PORT` ulioiweka).

## Endpoints

| Method | Path | Maelezo |
| --- | --- | --- |
| `GET` | `/` | Ukaguzi rahisi wa afya ya proxy |
| `GET` | `/api/health` | Inarudisha majibu ya upstream |
| `GET` | `/api/model-info` | Inarudisha taarifa za modeli |
| `POST` | `/api/analyze` | Inapokea picha kama raw bytes |

`POST /api/analyze` inahitaji:

- `Content-Type: image/jpeg` (au `image/png`, n.k.) au `application/octet-stream`
- Body: bytes za picha
- `X-Filename` (hiari): jina la faili linalotumwa upstream

Proxy inaunda multipart field `file` kwa upstream, kama API inavyohitaji.

Mfano:

```bash
curl -X POST http://localhost:8787/api/analyze \
  -H "Content-Type: image/jpeg" \
  -H "X-Filename: fundus.jpg" \
  --data-binary @fundus.jpg
```

## Kuunganisha app

App inatumia `OPTSAM_PROXY_URL` wakati wa build:

```bash
flutter run --dart-define=OPTSAM_PROXY_URL=http://10.0.2.2:8787
```

- Android emulator: `http://10.0.2.2:8787` (host machine)
- Web/iOS simulator: `http://localhost:8787`
- Simu halisi au production: URL ya HTTPS ya proxy iliyo-deploy

## Ku-deploy

Proxy ni server ya kawaida ya Node, inaweza kuwekwa kwenye Render, Railway, Fly.io, VPS, n.k.

- Weka `OPTSAM_API_KEY` kwenye environment variables za jukwaa (usiiweke kwenye repo).
- Weka `ALLOWED_ORIGINS` kwa domain za app yako badala ya `*` kama unatumia Flutter web.
- Hakikisha HTTPS inatumika.
- Usiweke `PORT` kwa mkono kama jukwaa linaitoa yenyewe.

## Usalama

- Key iliyokuwa ndani ya app inachukuliwa kama imevuja. **Badilisha (rotate) key hiyo** kwenye Optsam.
- Kama repo ni ya umma, key ya zamani iko kwenye git history. Rotate key, na futa history ikiwa inahitajika.
- Proxy ina rate limit kwa IP, lakini hiyo si authentication. Unaweza kuweka `PROXY_TOKEN`; ikiwa imewekwa, kila ombi la `/api/*` linahitaji header `X-Proxy-Token`. Kumbuka token iliyowekwa ndani ya app inaweza kutolewa; kwa production tumia uthibitisho halisi wa mtumiaji au App Check.
- Picha za retina ni data nyeti ya afya. Usiandike picha kwenye logs, na tumia HTTPS pekee.

## Tests

```powershell
node --test
```
