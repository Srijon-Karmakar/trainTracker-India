# Train tracker

Indian Railways trains on a map.

    npm install
    npm start        # http://localhost:3000

Needs Node 22.9 or newer. No key is needed for the main data source.

## Where the data comes from

1. **[Loko](https://loko.devh.in/docs)** (`public/loko.js`), called straight from each visitor's browser. Free, no key,
   4 requests a second per visitor. Its rules forbid scraping and server-side automation without asking first, so keep
   these calls in the browser. The map refreshes every 2 minutes and a followed train every minute, only while the tab is visible.
2. **[RailRadar](https://railradar.in/docs)** (`lib/api.js`), through this server, only when Loko fails. Needs
   `RAILRADAR_API_KEY` in `.env` (copy `.env.example`). The free plan has 500 requests a month, non-commercial use only.
3. **Simulated trains**, clearly labelled, if both are unavailable.

Between reports trains are carried forward at their reported speed, or a typical one for their category if they are under way
without one, for up to 10 minutes and never past the next station (the next halt for a followed train). Close up, other trains
follow the railway lines in the base map's tiles (`public/rails.js`).

## Train categories

`public/trainTypes.js` sorts trains by the first digit of their number, or by name when there is one. Loko's map has no names, so
`public/namedTrains.js` lists the exceptions (Vande Bharat, Rajdhani and so on). To pick up newly launched trains, search once with
a RailRadar key set so the server refreshes `.cache/directory.json` (weekly at most), then run `npm run train-types`.

## Before a public launch

- Ask Loko to confirm they are happy with your use.
- Check that the map's depiction of India's borders meets Indian legal requirements; the base map is OpenStreetMap data.
- Add rate limiting per visitor to the RailRadar fallback, and a paid plan if the site is commercial.

Run tests with `npm test`.
