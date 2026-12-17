import os
from typing import Any

import httpx
from pydantic_ai import Agent
from pydantic_ai.models.bedrock import BedrockConverseModel

# Bedrock accepts the IAM role of the container, so there is no API key to manage.
agent = Agent(
    BedrockConverseModel(os.environ["AI_MODEL"]),
    instructions="You are a helpful AI agent. Use the available tools when they help. Be concise.",
)


# Add a tool for each action or data source of your own application. The model sees the
# name, the parameters and the docstring of the function.
@agent.tool_plain
async def get_weather(city: str) -> dict[str, Any]:
    """Get the current weather in a city."""
    # Open-Meteo needs no API key.
    async with httpx.AsyncClient(timeout=10) as client:
        places = await client.get(
            "https://geocoding-api.open-meteo.com/v1/search",
            params={"name": city, "count": 1},
        )
        places.raise_for_status()
        results = places.json().get("results")
        if not results:
            return {"error": f'No city called "{city}" was found.'}
        place = results[0]
        forecast = await client.get(
            "https://api.open-meteo.com/v1/forecast",
            params={
                "latitude": place["latitude"],
                "longitude": place["longitude"],
                "current": "temperature_2m,precipitation,wind_speed_10m",
            },
        )
        forecast.raise_for_status()
    weather = forecast.json()
    return {
        "city": place["name"],
        "current": weather["current"],
        "units": weather["current_units"],
    }
