import { tool } from 'ai';
import { z } from 'zod';

const getJson = async (url: string) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${response.status}`);
  return response.json();
};

/** What the model can do besides writing. Add a tool for each action or data source of your own application. */
export const tools = {
  getWeather: tool({
    description: 'Get the current weather in a city.',
    inputSchema: z.object({ city: z.string() }),
    // Open-Meteo needs no API key.
    execute: async ({ city }) => {
      const places = await getJson(
        `https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(city)}`
      );
      const place = places.results?.[0];
      if (!place) return { error: `No city called "${city}" was found.` };
      const forecast = await getJson(
        `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,precipitation,wind_speed_10m`
      );
      return { city: place.name, country: place.country, current: forecast.current, units: forecast.current_units };
    }
  })
};
