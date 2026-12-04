---
bump: patch
---
### Changed

- **The header sky follows today's real sunrise and sunset.** Morning, day, evening and night, and the sun's path, now come from the sunrise and sunset where the browser is (a rough location from its time zone, so there's no permission prompt), not from fixed hours. In a Seattle December it is dark by 5pm, as it should be. After sunset the disc is the pale moon, never a sun. `?date=YYYY-MM-DD` together with `?at=HH:MM` pins any season and time of day.
