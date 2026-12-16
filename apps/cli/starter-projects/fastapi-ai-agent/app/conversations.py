import os

import boto3
from pydantic_ai.messages import ModelMessage, ModelMessagesTypeAdapter

table = boto3.resource("dynamodb").Table(os.environ["STP_CONVERSATIONS_NAME"])


def load_conversation(conversation_id: str) -> list[ModelMessage]:
    item = table.get_item(Key={"id": conversation_id}).get("Item")
    return ModelMessagesTypeAdapter.validate_json(item["messages"]) if item else []


def save_conversation(conversation_id: str, messages: list[ModelMessage]) -> None:
    """Keeps a whole conversation in one item, which DynamoDB limits to 400 KB."""
    serialized = ModelMessagesTypeAdapter.dump_json(messages).decode()
    table.put_item(Item={"id": conversation_id, "messages": serialized})
