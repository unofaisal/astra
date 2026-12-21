"""Voice mode: give the browser a short-lived LiveKit token and ask for the voice agent."""

import os
import uuid
from datetime import timedelta


def create_token(user: str, url: str, key: str, secret: str) -> dict:
    if not (url and key and secret):
        raise ValueError("Add your LiveKit details under Settings, Voice calls.")
    from livekit import api

    room = f"chat-{uuid.uuid4().hex}"
    token = (
        api.AccessToken(key, secret)
        .with_identity(f"{user}-{uuid.uuid4().hex[:6]}")
        .with_ttl(timedelta(minutes=10))
        .with_grants(api.VideoGrants(room_join=True, room=room))
        .with_room_config(api.RoomConfiguration(agents=[api.RoomAgentDispatch(agent_name="astra", metadata="chat")]))
    )
    return {"url": url, "token": token.to_jwt()}
