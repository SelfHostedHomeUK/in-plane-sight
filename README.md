# In Plane Sight

Are they spraying chemicals? Or just going to Alicante 🤷🏻‍♂️ ✈️ 🏖️

**[Try it on your own sky](https://inplanesight.selfhostedhome.co.uk)** or [read the story behind it](https://selfhostedhome.co.uk/in-plane-sight/)

![Three phone screens: the search page, the sky map with its trail forecast, and a list of flights with their routes](docs/screenshot.png)

Shows the planes above you, where they're going, and whether today's weather will make their trails linger. Runs in one small Docker container. No API keys, no database, no npm packages.

## Run it

```
docker compose up -d --build
```

Then open `http://your-server:3015`.

Browsers only share location over HTTPS. On a plain `http://` LAN address, type a town or postcode, or set a home location below.

To see it with sample data first:

```
DEMO=1 docker compose up --build
```

## Settings

All optional. Put `TRUST_PROXY`, `STATS` and `TZ` in a file called `.env` next to `docker-compose.yml`, so they survive an update:

```
TRUST_PROXY=1
STATS=1
TZ=Europe/London
```

Set the others in `docker-compose.yml`.

| Setting | What it does |
| --- | --- |
| `DEFAULT_LAT`, `DEFAULT_LON`, `DEFAULT_NAME` | Opens straight onto your own sky. Anyone who can open the page can see this location, so leave it out on a public site. |
| `RECEIVER_URL` | Uses your own ADS-B receiver for positions, e.g. `http://192.168.1.50/tar1090/data/aircraft.json`. Routes are still looked up online. |
| `RADIUS_NM` | How far to look, in nautical miles. Default 25. |
| `TRUST_PROXY` | Set to `1` behind a Cloudflare Tunnel, so the request limit applies per visitor and not to everyone at once. Leave it at `0` otherwise, or visitors can dodge the limit by faking their address. |
| `STATS` | Set to `1` to keep a daily tally. Off by default. See below. |
| `TZ` | Your time zone, so the tally's days start at midnight where you are. Default `UTC`. |
| `REQUESTS_PER_MINUTE` | Limit per visitor. Default 20. |
| `USER_AGENT` | How you introduce yourself to the free services. Adding a contact address is polite. |

## How the trail forecast works

1. Aircraft report pressure altitude, which converts to a pressure level.
2. Temperature and humidity at that level come from the ECMWF forecast via Open-Meteo.
3. The Schmidt-Appleman criterion (Schumann 1996 approximation) says whether a trail can form.
4. If the air is at or close to saturation over ice, the trail lingers. If not, it fades.

Humidity at cruising height is hard to forecast, so it will be wrong sometimes.

## Being polite to free services

Plane positions are cached for 15 seconds, routes for 12 hours and weather for an hour. There's a ceiling on calls to each service however busy the page gets.

- [adsb.lol](https://adsb.lol) is run by volunteers. Its limits vary with load, and it says an API key will be needed in future, which you get by feeding it data.
- [Open-Meteo](https://open-meteo.com/en/terms) is free for non-commercial use, up to 10,000 calls a day. A site with adverts or subscriptions counts as commercial.

## Privacy

The browser rounds the location to two decimal places (about a kilometre) before sending it. It travels in the request body, so it stays out of access logs. It's held in memory briefly for caching and never written to disk, with or without the tally. The plane and weather services see your server's address, not the visitor's.

### The tally

With `STATS=1`, the app counts pages opened, skies checked and Alicante flights spotted, by day. It stores those numbers and the Alicante callsigns, and nothing about visitors. The page tells visitors it's counting.

See it at `http://your-server:3015/stats`. That page refuses anything arriving through a proxy, so it isn't visible through a Cloudflare Tunnel. If you open the port to the internet directly, anyone could see it.

## Tests

```
node --test
```

## Credits

Planes: adsb.lol. Routes, airlines and aircraft types: [Virtual Radar Server standing data](https://github.com/vradarserver/standing-data) (CC0). Weather: Open-Meteo and ECMWF (CC BY 4.0). UK postcodes: postcodes.io.

## Licence

MIT. See [LICENSE](LICENSE).

Built by Rich at [Self Hosted Home UK](https://selfhostedhome.co.uk).
