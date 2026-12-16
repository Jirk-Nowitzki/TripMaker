# TripMaker

**Switchback** is a hike finder for all 50 U.S. states.

- Search trails near any city, or near your current location, with a radius from 5 to 60 miles.
- Filter by difficulty, round-trip length and straight-line distance from your city, or show only trails on state parks and forests.
- Day hikes and backpacking trips are listed separately.
- Each trail has an interactive map (Topo, Streets or Satellite), an elevation profile and a packing list for a day hike or a backpacking trip.
- Download a printable map (PNG), a GPX track or a printed trail sheet to use on the trail.
- About 10 photos per trail from Wikimedia Commons, taken near the trail, with a full-screen viewer and photo credits.
- For backpacking, campgrounds, backcountry sites and shelters within half a mile of the trail, with suggested stops for each night. They're marked on the map, the GPX file and the printable map.
- A wish list saved in your browser: save hikes you want to do, add notes, and mark them done.
- Every trail links to its state's official parks website.

## Run locally

It's a static site with no build step. Serve the folder over HTTP rather than opening `index.html` directly:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Data sources

- Trails and park boundaries: [OpenStreetMap](https://www.openstreetmap.org/copyright) via the Overpass API
- City search: Nominatim
- Elevation: [Open-Meteo](https://open-meteo.com/)
- Photos: [Wikimedia Commons](https://commons.wikimedia.org/)
- Map tiles: OpenTopoMap, OpenStreetMap and Esri

Lengths, climbs, difficulty ratings and times are estimates. Check the state's official site for closures, permits and conditions.
